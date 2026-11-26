import type { Route, Handler } from "../shared/route.js";
import type { AuthController } from "./auth.controller.js";
import {
    phoneInput,
    challengeOutput,
    verifyInput,
    refreshInput,
    tokens,
} from "./auth.validation.js";
import { profile } from "../user/user.validation.js";

/**
 * Registers all authentication routes.
 *
 * @param route  Route registrar (method, path, summary, options, handler)
 * @param c      AuthController with the handlers
 * @param me     Handler for "current user profile" (comes from the user module)
 */
export function registerAuth(route: Route, c: AuthController, me: Handler) {
    /* ---------------------------------------------------------------------- */
    /*                       Public routes (no login needed)                  */
    /* ---------------------------------------------------------------------- */

    // Send OTP and resend OTP use the same handler, so register both in a loop.
    for (const action of ["send-otp", "resend-otp"]) {
        route(
            "post",
            `/auth/${action}`,
            "Verification code requested",
            {
                input: phoneInput,
                output: challengeOutput,
                status: 202, // accepted: the OTP is on its way
                example: { phone: "+12025550123" },
            },
            c.challenge,
        );
    }

    // Verify the OTP, then return the user and tokens.
    route(
        "post",
        "/auth/verify-otp",
        "Verify code and start a session",
        {
            input: verifyInput,
            output: tokens.extend({ user: profile }), // tokens + user profile
            example: { phone: "+12025550123", code: "123456" },
        },
        c.verify,
    );

    // Swap the refresh token for a new access token and refresh token.
    route(
        "post",
        "/auth/refresh",
        "Rotate refresh token",
        {
            input: refreshInput,
            output: tokens,
        },
        c.refresh,
    );

    /* ---------------------------------------------------------------------- */
    /*                    Protected routes (access token required)            */
    /* ---------------------------------------------------------------------- */

    const auth = { protected: true };

    // Logout from this device only.
    route("post", "/auth/logout", "Revoke current session", auth, c.logout);

    // Logout from all devices.
    route("post", "/auth/logout-all", "Revoke all sessions", auth, c.logoutAll);

    // Logged-in user's profile.
    route(
        "get",
        "/auth/me",
        "Read current profile",
        { ...auth, output: profile },
        me,
    );
}