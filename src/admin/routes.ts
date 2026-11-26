import { z } from "zod";
import type { Route } from "../shared/route.js";
import { tokens, refreshInput } from "../auth/auth.validation.js";
import { AdminAuth } from "./auth.js";

const email = z.email().max(254).trim().toLowerCase();
const role = z.enum(["SUPER_ADMIN", "ADMIN"]);
const admin = z.object({
    id: z.string(),
    email: z.email(),
    name: z.string(),
    role,
    permissions: z.array(z.string()),
});
const login = z.strictObject({ email, password: z.string().min(1).max(256) });
export function registerAdminAuth(route: Route, auth: AdminAuth) {
    const root = "/admin/auth/";
    route(
        "post",
        root + "register",
        "Register a dashboard administrator",
        {
            adminBearer: true,
            status: 201,
            description:
                "For the first account, authorize with the local ADMIN_BOOTSTRAP_TOKEN and omit role. After bootstrap, authorize with a super admin access token. Further registrations default to ADMIN.",
            input: login.extend({
                password: z.string().min(12).max(256),
                name: z.string().trim().min(1).max(100),
                role: role.optional(),
            }),
            output: z.object({ admin }),
        },
        (req) => auth.register(req.headers.authorization, req.body),
    );
    route(
        "post",
        root + "login",
        "Sign in to the admin dashboard",
        { input: login, output: tokens.extend({ admin }) },
        (req) => auth.login(req.body.email, req.body.password),
    );
    route(
        "post",
        root + "refresh",
        "Rotate the admin session tokens",
        { input: refreshInput, output: tokens },
        (req) => auth.refresh(req.body.refreshToken),
    );
    route(
        "get",
        root + "me",
        "Read the signed-in administrator",
        { adminBearer: true, output: z.object({ admin }) },
        async (req) => ({
            admin: (await auth.authenticate(req.headers.authorization)).admin,
        }),
    );
    route(
        "post",
        root + "logout",
        "End the current admin session",
        { adminBearer: true },
        async (req) =>
            auth.logout(
                (await auth.authenticate(req.headers.authorization)).id,
            ),
    );
}
