import express, {
    type Request,
    type Response,
    type RequestHandler,
} from "express";
import { randomUUID } from "node:crypto";
import helmet from "helmet";
import cors from "cors";
import multer from "multer";

import swagger from "swagger-ui-express";
import { z } from "zod";
import { Prisma } from "@prisma/client";

import type { Route } from "./shared/route.js";
import { Identity } from "./auth/auth.service.js";
import { ApiError } from "./shared/api-error.js";
import { registerAuth } from "./auth/auth.routes.js";
import { AuthController } from "./auth/auth.controller.js";
import { UserController } from "./user/user.controller.js";
import { UserService } from "./user/user.service.js";
import { registerUsers } from "./user/user.routes.js";
import { profile } from "./user/user.validation.js";
import { registerHealth } from "./health/health.routes.js";
import { rateLimit, redisReady } from "./infra.js";
import { registerContests } from "./contests.js";
import { registerCricket } from "./cricket/routes.js";
import type { CricketCache } from "./cricket/reads.js";
import { requireCricketOperator } from "./cricket/operator.js";
import { AdminAuth } from "./admin/auth.js";
import { registerAdminAuth } from "./admin/routes.js";
import { fallbackReadLimiter } from "./cricket/read-limit.js";

/* -------------------------------------------------------------------------- */
/*                               Shared helpers                               */
/* -------------------------------------------------------------------------- */

const text = z.string();
const empty = z.object({});

/** Converts a Zod schema into JSON Schema (used for the Swagger docs). */
const schema = (type: z.ZodType) =>
    z.toJSONSchema(type, {
        target: "draft-7",
        io: "input",
        unrepresentable: "any",
    });

/* -------------------------------------------------------------------------- */
/*                                  createApp                                 */
/* -------------------------------------------------------------------------- */

export function createApp(
    identity: Identity,
    deps = { rateLimit, redisReady },
    requireAdmin?: (authorization: string, permission: string) => Promise<void>,
    cricketCache?: () => Promise<CricketCache>,
) {
    const catalogBody = express.json({ limit: "2mb" }),
        defaultBody = express.json({ limit: "32kb" });
    const db = identity.db;
    const adminAuth = new AdminAuth(db);
    const app = express();
    const localReadLimit = fallbackReadLimiter();

    /* ---------------------------- Global middleware -------------------------- */

    app.disable("x-powered-by");

    // Give every request a unique id (also sent back in the X-Request-ID header).
    app.use((_req, res, next) => {
        res.locals.requestId = randomUUID();
        res.set("X-Request-ID", res.locals.requestId);
        next();
    });

    app.use(
        helmet(), // security headers
        cors({ origin: process.env.CORS_ORIGIN || false }), // CORS (off by default)
        (req: Request, res: Response, next: express.NextFunction) =>
            (req.path === "/api/v1/admin/cricket/catalog/file"
                ? catalogBody
                : defaultBody)(req, res, next), // JSON body parser, 32kb max
    );

    /* ------------------------------ Route builder ---------------------------- */

    // Swagger "paths" are collected here as routes get registered.
    const paths: Record<string, Record<string, unknown>> = {};

    // Avatar upload: 1 file, no extra fields, 2 MB max, kept in memory.
    const upload = multer({
        storage: multer.memoryStorage(),
        limits: { files: 1, fields: 0, fileSize: 2 * 1024 * 1024 },
    }).single("avatar");

    /**
     * Registers one route. It does two jobs:
     *   1. adds the route to Express (with rate limit, auth, upload, validation)
     *   2. adds the same route to the Swagger/OpenAPI docs
     */
    const route: Route = (method, path, summary, opt, handler) => {
        // Auth and user routes are served under the /api/v1 prefix
        const url =
            opt.cricket ||
            path === "/contests" ||
            path.startsWith("/contests/") ||
            path.startsWith("/admin/") ||
            path.startsWith("/auth/") ||
            path.startsWith("/users/")
                ? "/api/v1" + path
                : path;

        // Swagger group name
        const adminRoute = path.startsWith("/admin/auth/");
        const tag = /^(\/admin)?\/contests(\/|$)/.test(path)
            ? "Contests"
            : adminRoute
              ? "Admin authentication"
              : opt.cricket
                ? "Cricket"
                : path.startsWith("/auth/")
                  ? "Authentication"
                  : path.startsWith("/users/")
                    ? "Users"
                    : "Health";

        const status = opt.status ?? 200;

        // Every success response has the same envelope: success, message, data, meta.
        const output = schema(
            z.object({
                success: z.literal(true),
                message: text,
                data: opt.output ?? empty,
                meta: opt.paged
                    ? z.object({
                          page: z.number(),
                          limit: z.number(),
                          total: z.number(),
                      })
                    : empty,
            }),
        );

        /* -------------------- Swagger: responses -------------------- */

        const responses: Record<string, unknown> = {
            // Success response
            [status]: {
                description: summary,
                content: opt.image
                    ? {
                          "image/webp": {
                              schema: { type: "string", format: "binary" },
                          },
                      }
                    : { "application/json": { schema: output } },
            },
        };

        // Common error responses, shown on every route
        for (const code of [
            400,
            401,
            ...(opt.permission || opt.adminBearer ? [403] : []),
            404,
            409,
            429,
            500,
            503,
        ])
            responses[code] = {
                description: {
                    400: "Invalid request",
                    401: "Invalid session or credentials",
                    403: "Missing admin permission",
                    404: "Missing resource",
                    409: "Conflict",
                    429: "Rate limit",
                    500: "Server error",
                    503: "Service unavailable",
                }[code],
                content: {
                    "application/json": {
                        schema: { $ref: "#/components/schemas/ApiError" },
                        ...(opt.cricket
                            ? {
                                  example: {
                                      success: false,
                                      message: (
                                          {
                                              400: "Invalid request",
                                              401: "Admin authentication required",
                                              403: "Missing admin permission",
                                              404: "Match has not been imported",
                                              409: "Configure selected cricket match IDs first",
                                              429: "Try again later",
                                              500: "Internal server error",
                                              503: "Service unavailable",
                                          } as Record<number, string>
                                      )[code],
                                      error: {
                                          code: (
                                              {
                                                  400: "VALIDATION_ERROR",
                                                  401: "UNAUTHORIZED",
                                                  403: "FORBIDDEN",
                                                  404: "NOT_FOUND",
                                                  409: "NOT_SELECTED",
                                                  429: "RATE_LIMITED",
                                                  500: "INTERNAL_ERROR",
                                                  503: "SERVICE_UNAVAILABLE",
                                              } as Record<number, string>
                                          )[code],
                                          details: [],
                                      },
                                      requestId: "example-request-id",
                                  },
                              }
                            : {}),
                    },
                },
            };

        /* ------------------ Swagger: operation entry ------------------ */

        (paths[url.replace(/:id\b/g, "{id}")] ??= {})[method] = {
            tags: [tag],
            summary,
            description: opt.description ?? summary,
            security:
                opt.permission || opt.adminBearer
                    ? [{ adminBearer: [] }]
                    : opt.protected
                      ? [{ bearerAuth: [] }]
                      : [],
            ...(url.includes(":id")
                ? {
                      parameters: [
                          {
                              in: "path",
                              name: "id",
                              required: true,
                              description: "Selected CricAPI match ID",
                              schema: { type: "string", format: "uuid" },
                          },
                      ],
                  }
                : {}),
            responses,

            // Paged routes get ?page= and ?limit= query parameters
            ...(opt.paged
                ? {
                      parameters: ["page", "limit"].map((name, i) => ({
                          name,
                          in: "query",
                          schema: {
                              type: "integer",
                              minimum: 1,
                              maximum: i ? 100 : 1000000,
                              default: i ? 20 : 1,
                          },
                      })),
                  }
                : {}),

            // Request body: file upload (multipart) or JSON
            ...(opt.input || opt.file
                ? {
                      requestBody: {
                          required: true,
                          content: opt.file
                              ? {
                                    "multipart/form-data": {
                                        schema: {
                                            type: "object",
                                            required: ["avatar"],
                                            properties: {
                                                avatar: {
                                                    type: "string",
                                                    format: "binary",
                                                },
                                            },
                                        },
                                    },
                                }
                              : {
                                    "application/json": {
                                        schema: schema(opt.input!),
                                        example: opt.example,
                                    },
                                },
                      },
                  }
                : {}),
        };

        /* -------------------- Express: middleware chain -------------------- */

        const middleware: RequestHandler[] = [];

        // 1) Rate limit per IP (30 for public auth routes, 240 for the rest)
        if (url.startsWith("/api/"))
            middleware.push(async (req, _res, next) => {
                try {
                    await deps.rateLimit(
                        "ip:" + req.ip,
                        adminRoute ||
                            (tag === "Authentication" && !opt.protected)
                            ? 30
                            : 240,
                    );
                } catch (error) {
                    if (!(
                        opt.cricket &&
                        !opt.permission &&
                        method === "get" &&
                        error instanceof ApiError &&
                        error.status === 503
                    ))
                        throw error;
                    localReadLimit(req.ip ?? "unknown");
                }
                next();
            });

        // 2) Login check for protected routes + rate limit per user (120)
        if (opt.protected)
            middleware.push(async (req, res, next) => {
                res.locals.session = await identity.authenticate(
                    req.headers.authorization,
                );
                await deps.rateLimit("user:" + res.locals.session.userId, 120);
                next();
            });

        // 3) File upload (avatar)
        if (opt.permission)
            middleware.push(async (req, _res, next) => {
                if (!req.headers.authorization)
                    throw new ApiError(
                        401,
                        "UNAUTHORIZED",
                        "Admin authentication required",
                    );
                const header = req.headers.authorization;
                if (requireAdmin) await requireAdmin(header, opt.permission!);
                else if (header.split(".").length === 3) {
                    const session = await adminAuth.authenticate(header);
                    if (!session.admin.permissions.includes(opt.permission!))
                        throw new ApiError(
                            403,
                            "FORBIDDEN",
                            "Missing admin permission",
                        );
                } else await requireCricketOperator(header, opt.permission!);
                next();
            });
        if (opt.file) middleware.push(upload);
        if (adminRoute)
            middleware.push((req, res, next) => {
                res.set("Cache-Control", "no-store");
                if (opt.adminBearer && !req.headers.authorization)
                    throw new ApiError(
                        401,
                        "UNAUTHORIZED",
                        "Admin authentication required",
                    );
                next();
            });

        /* ---------------------- Express: final handler --------------------- */

        app[method](url, ...middleware, async (req, res) => {
            // Validate the request body with the route's input schema
            if (opt.input) {
                req.body = opt.input.parse(req.body);
            }

            // Run the controller; whatever it returns becomes `data`
            const data = await handler(req, res);

            // Send the standard success response (unless the handler already did)
            if (!res.headersSent)
                res.status(status).json({
                    success: true,
                    message: summary,
                    data: data ?? {},
                    meta: res.locals.meta ?? {},
                });
        });
    };

    /* -------------------------- Register all routes -------------------------- */

    const users = new UserController(new UserService(db));

    registerHealth(route, db, deps.redisReady);
    registerAuth(route, new AuthController(identity), users.profile);
    registerUsers(route, users);
    registerCricket(route, db, cricketCache);
    registerContests(route, db);
    registerAdminAuth(route, adminAuth);

    /* ------------------------- Swagger / OpenAPI docs ------------------------ */

    const doc = {
        openapi: "3.1.0",
        info: {
            title: "FantasyPlay API",
            version: "1.0.0",
            description:
                "Phase A covers phone verification, sessions and user profiles. To try a protected operation, send an OTP, verify it, then paste the returned accessToken into Authorize. Use the refreshToken only with POST /api/v1/auth/refresh and save the replacement pair after each rotation.",
        },
        tags: [
            {
                name: "Admin authentication",
                description: "Bootstrap, registration and dashboard sessions.",
            },
            {
                name: "Cricket",
                description:
                    "Saved selected matches, squads, scorecards and operator sync controls.",
            },
            {
                name: "Health",
                description: "Process liveness and database/Redis readiness.",
            },
            {
                name: "Authentication",
                description:
                    "OTP delivery, login, token rotation and session revocation.",
            },
            {
                name: "Users",
                description:
                    "Profile, avatar, preferences and participation for the signed-in user.",
            },
        ],
        paths,
        components: {
            // "Authorize" button in Swagger (Bearer JWT)
            securitySchemes: {
                adminBearer: {
                    type: "http",
                    scheme: "bearer",
                    description:
                        "Configured cricket operator or an integrated Phase B administrator with match.write permission",
                },
                bearerAuth: {
                    type: "http",
                    scheme: "bearer",
                    bearerFormat: "JWT",
                },
            },
            schemas: {
                User: schema(profile),

                // Shape of every error response
                ApiError: schema(
                    z.object({
                        success: z.literal(false),
                        message: text,
                        error: z.object({
                            code: text,
                            details: z.array(z.unknown()),
                        }),
                        requestId: text,
                    }),
                ),
            },
        },
    };

    app.locals.openApi = doc;

    // Raw OpenAPI JSON
    app.get("/api-docs.json", (_req, res) => res.json(doc));

    // Swagger UI page
    app.use(
        "/api-docs",
        swagger.serve,
        swagger.setup(null, {
            customSiteTitle: "FantasyPlay API Reference",
            swaggerOptions: { url: "/api-docs.json", deepLinking: true },
        }),
    );

    /* ------------------------------ 404 + errors ----------------------------- */

    // Any URL that matched nothing above
    app.use(() => {
        throw new ApiError(404, "NOT_FOUND", "Route not found");
    });

    // Central error handler: turns every error into the standard error JSON.
    const errors: express.ErrorRequestHandler = (err, _req, res, _next) => {
        // Default: unknown error -> 500
        let mapped = new ApiError(
            500,
            "INTERNAL_ERROR",
            "Internal server error",
        );

        if (err instanceof ApiError) {
            // Our own errors (401, 429, 503 ...)
            mapped = err;
        } else if (
            // Bad input: Zod, multer, broken JSON, body too large
            err instanceof z.ZodError ||
            err instanceof multer.MulterError ||
            err?.type === "entity.parse.failed" ||
            err?.type === "entity.too.large"
        ) {
            mapped = new ApiError(400, "VALIDATION_ERROR", "Invalid request");
        } else if (err instanceof Prisma.PrismaClientInitializationError) {
            // Database is down
            mapped = new ApiError(
                503,
                "SERVICE_UNAVAILABLE",
                "Database unavailable",
            );
        }

        res.status(mapped.status).json({
            success: false,
            message: mapped.message,
            error: {
                code: mapped.code,
                // For validation errors, list which fields are wrong
                details:
                    err instanceof z.ZodError
                        ? err.issues.map((i) => ({
                              path: i.path,
                              message: i.message,
                          }))
                        : [],
            },
            requestId: res.locals.requestId,
        });
    };

    app.use(errors);

    return app;
}
