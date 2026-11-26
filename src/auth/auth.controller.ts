import type { Handler } from "../shared/route.js";
import type { Identity } from "./auth.service.js";

/**
 * AuthController
 * --------------
 * HTTP layer for authentication. Each handler only reads the request
 * and passes the data to the `Identity` service, where the real logic lives.
 */
export class AuthController {
    constructor(private identity: Identity) {}

    /** Step 1: generate an OTP for the phone number. */
    challenge: Handler = (req, res) => {
        res.set("Cache-Control", "no-store");
        return this.identity.challenge(req.body.phone);
    };

    /** Step 2: check the OTP, then return the user and tokens (login or signup). */
    verify: Handler = (req) =>
        this.identity.verify(req.body.phone, req.body.code);

    /** Exchange a refresh token for a new access token and refresh token. */
    refresh: Handler = (req) => this.identity.rotate(req.body.refreshToken);

    /** Log out of the current session only. */
    logout: Handler = (_, res) =>
        this.identity.logout(res.locals.session, false);

    /** Log out of every session of this user (all devices). */
    logoutAll: Handler = (_, res) =>
        this.identity.logout(res.locals.session, true);
}
