import { z } from "zod";
import type { Route } from "../shared/route.js";
import { tokens, refreshInput } from "../auth/auth.validation.js";
import { AdminAuth } from "./auth.js";

/* -------------------------------------------------------------------------- */
/*                              Validation schemas                            */
/* -------------------------------------------------------------------------- */

// Email: valid format, max 254 chars, trimmed and lowercased so that
// "Admin@Mail.com " and "admin@mail.com" are treated as the same account.
const email = z.email().max(254).trim().toLowerCase();

// Allowed admin roles.
const role = z.enum(["SUPER_ADMIN", "ADMIN"]);

// Admin profile shape returned in API responses (never includes the password).
const admin = z.object({
    id: z.string(),
    email: z.email(),
    name: z.string(),
    role,
    permissions: z.array(z.string()),
});

// Login body. strictObject rejects any unknown fields in the request.
const login = z.strictObject({ email, password: z.string().min(1).max(256) });

/* -------------------------------------------------------------------------- */
/*                                Route registration                          */
/* -------------------------------------------------------------------------- */

/**
 * Registers all admin authentication endpoints under /admin/auth/.
 *
 * Endpoints:
 *  - POST /admin/auth/register  -> create a new admin
 *  - POST /admin/auth/login     -> sign in, get access + refresh tokens
 *  - POST /admin/auth/refresh   -> rotate the tokens
 *  - GET  /admin/auth/me        -> get the signed-in admin
 *  - POST /admin/auth/logout    -> end the current session
 */
export function registerAdminAuth(route: Route, auth: AdminAuth) {
    // Common URL prefix for every route below.
    const root = "/admin/auth/";

    // ---------------------------------------------------------------------- //
    // POST /admin/auth/register
    // Creates a dashboard administrator.
    // ---------------------------------------------------------------------- //
    route(
        "post",
        root + "register",
        "Register a dashboard administrator",
        {
            adminBearer: true, // Requires an Authorization: Bearer header
            status: 201, // Respond with "201 Created" on success
            description:
                "For the first account, authorize with the local ADMIN_BOOTSTRAP_TOKEN and omit role. After bootstrap, authorize with a super admin access token. Further registrations default to ADMIN.",
            // Same fields as login, but with stricter rules for registration:
            // a password of at least 12 characters, a name, and an optional role.
            input: login.extend({
                password: z.string().min(12).max(256),
                name: z.string().trim().min(1).max(100),
                role: role.optional(),
            }),
            output: z.object({ admin }),
        },
        // Passes the Authorization header too, so the service can tell
        // bootstrap token calls apart from super admin calls.
        (req) => auth.register(req.headers.authorization, req.body),
    );

    // ---------------------------------------------------------------------- //
    // POST /admin/auth/login
    // Signs in with email + password and returns the tokens and admin profile.
    // ---------------------------------------------------------------------- //
    route(
        "post",
        root + "login",
        "Sign in to the admin dashboard",
        { input: login, output: tokens.extend({ admin }) },
        (req) => auth.login(req.body.email, req.body.password),
    );

    // ---------------------------------------------------------------------- //
    // POST /admin/auth/refresh
    // Exchanges a refresh token for a new access + refresh token pair.
    // ---------------------------------------------------------------------- //
    route(
        "post",
        root + "refresh",
        "Rotate the admin session tokens",
        { input: refreshInput, output: tokens },
        (req) => auth.refresh(req.body.refreshToken),
    );

    // ---------------------------------------------------------------------- //
    // GET /admin/auth/me
    // Returns the profile of the currently signed-in admin.
    // ---------------------------------------------------------------------- //
    route(
        "get",
        root + "me",
        "Read the signed-in administrator",
        { adminBearer: true, output: z.object({ admin }) },
        async (req) => ({
            // authenticate() validates the access token and returns
            // { id: sessionId, admin }. Only the admin part is sent back.
            admin: (await auth.authenticate(req.headers.authorization)).admin,
        }),
    );

    // ---------------------------------------------------------------------- //
    // POST /admin/auth/logout
    // Revokes the current session.
    // ---------------------------------------------------------------------- //
    route(
        "post",
        root + "logout",
        "End the current admin session",
        { adminBearer: true },
        async (req) =>
            // Validate the token first, then revoke that session by its id.
            auth.logout(
                (await auth.authenticate(req.headers.authorization)).id,
            ),
    );
}