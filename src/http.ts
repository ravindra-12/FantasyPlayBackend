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

const text = z.string();
const empty = z.object({});
const schema = (type: z.ZodType) =>
  z.toJSONSchema(type, {
    target: "draft-7",
    io: "input",
    unrepresentable: "any",
  });
export function createApp(
  identity: Identity,
  deps = { rateLimit, redisReady },
) {
  const db = identity.db;
  const app = express();
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.locals.requestId = randomUUID();
    res.set("X-Request-ID", res.locals.requestId);
    next();
  });
  app.use(
    helmet(),
    cors({ origin: process.env.CORS_ORIGIN || false }),
    express.json({ limit: "32kb" }),
  );
  const paths: Record<string, Record<string, unknown>> = {};
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { files: 1, fields: 0, fileSize: 2 * 1024 * 1024 },
  }).single("avatar");
  const route: Route = (method, path, summary, opt, handler) => {
    const url =
      path.startsWith("/auth/") || path.startsWith("/users/")
        ? "/api/v1" + path
        : path;
    const tag = path.startsWith("/auth/")
      ? "Authentication"
      : path.startsWith("/users/")
        ? "Users"
        : "Health";
    const status = opt.status ?? 200;
    const output = schema(
      z.object({
        success: z.literal(true),
        message: text,
        data: opt.output ?? empty,
        meta: opt.paged
          ? z.object({ page: z.number(), limit: z.number(), total: z.number() })
          : empty,
      }),
    );
    const responses: Record<string, unknown> = {
      [status]: {
        description: summary,
        content: opt.image
          ? { "image/webp": { schema: { type: "string", format: "binary" } } }
          : { "application/json": { schema: output } },
      },
    };
    for (const code of [400, 401, 404, 409, 429, 500, 503])
      responses[code] = {
        description: {
          400: "Invalid request",
          401: "Invalid session or credentials",
          404: "Missing resource",
          409: "Conflict",
          429: "Rate limit",
          500: "Server error",
          503: "Service unavailable",
        }[code],
        content: {
          "application/json": {
            schema: { $ref: "#/components/schemas/ApiError" },
          },
        },
      };
    (paths[url] ??= {})[method] = {
      tags: [tag],
      summary,
      description: summary,
      security: opt.protected ? [{ bearerAuth: [] }] : [],
      responses,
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
                          avatar: { type: "string", format: "binary" },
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
    const middleware: RequestHandler[] = [];
    if (url.startsWith("/api/"))
      middleware.push(async (req, _res, next) => {
        await deps.rateLimit(
          "ip:" + req.ip,
          tag === "Authentication" && !opt.protected ? 30 : 240,
        );
        next();
      });
    if (opt.protected)
      middleware.push(async (req, res, next) => {
        res.locals.session = await identity.authenticate(
          req.headers.authorization,
        );
        await deps.rateLimit("user:" + res.locals.session.userId, 120);
        next();
      });
    if (opt.file) middleware.push(upload);
    app[method](url, ...middleware, async (req, res) => {
      if (opt.input) {
        req.body = opt.input.parse(req.body);
      }
      const data = await handler(req, res);
      if (!res.headersSent)
        res.status(status).json({
          success: true,
          message: summary,
          data: data ?? {},
          meta: res.locals.meta ?? {},
        });
    });
  };
  const users = new UserController(new UserService(db));
  registerHealth(route, db, deps.redisReady);
  registerAuth(route, new AuthController(identity), users.profile);
  registerUsers(route, users);
  const doc = {
    openapi: "3.1.0",
    info: {
      title: "FantasyPlay API",
      version: "1.0.0",
      description: "Phase A covers phone verification, sessions and user profiles. To try a protected operation, send an OTP, verify it, then paste the returned accessToken into Authorize. Use the refreshToken only with POST /api/v1/auth/refresh and save the replacement pair after each rotation.",
    },
    tags: [
      { name: "Health", description: "Process liveness and database/Redis readiness." },
      { name: "Authentication", description: "OTP delivery, login, token rotation and session revocation." },
      { name: "Users", description: "Profile, avatar, preferences and participation for the signed-in user." },
    ],
    paths,
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
      },
      schemas: {
        User: schema(profile),
        ApiError: schema(
          z.object({
            success: z.literal(false),
            message: text,
            error: z.object({ code: text, details: z.array(z.unknown()) }),
            requestId: text,
          }),
        ),
      },
    },
  };
  app.locals.openApi = doc;
  app.get("/api-docs.json", (_req, res) => res.json(doc));
  app.use("/api-docs", swagger.serve, swagger.setup(null, {
    customSiteTitle: "FantasyPlay API Reference",
    swaggerOptions: { url: "/api-docs.json", deepLinking: true },
  }));
  app.use(() => {
    throw new ApiError(404, "NOT_FOUND", "Route not found");
  });
  const errors: express.ErrorRequestHandler = (err, _req, res, _next) => {
    let mapped = new ApiError(500, "INTERNAL_ERROR", "Internal server error");
    if (err instanceof ApiError) mapped = err;
    else if (
      err instanceof z.ZodError ||
      err instanceof multer.MulterError ||
      err?.type === "entity.parse.failed" ||
      err?.type === "entity.too.large"
    )
      mapped = new ApiError(400, "VALIDATION_ERROR", "Invalid request");
    else if (err instanceof Prisma.PrismaClientInitializationError)
      mapped = new ApiError(503, "SERVICE_UNAVAILABLE", "Database unavailable");
    res.status(mapped.status).json({
      success: false,
      message: mapped.message,
      error: {
        code: mapped.code,
        details:
          err instanceof z.ZodError
            ? err.issues.map((i) => ({ path: i.path, message: i.message }))
            : [],
      },
      requestId: res.locals.requestId,
    });
  };
  app.use(errors);
  return app;
}
