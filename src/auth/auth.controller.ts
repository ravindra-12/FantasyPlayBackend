import type { Handler } from "../shared/route.js";
import type { Identity } from "./auth.service.js";
export class AuthController {
  constructor(private identity: Identity) {}
  challenge: Handler = (req) => this.identity.challenge(req.body.phone);
  verify: Handler = (req) =>
    this.identity.verify(req.body.phone, req.body.code);
  refresh: Handler = (req) => this.identity.rotate(req.body.refreshToken);
  logout: Handler = (_, res) => this.identity.logout(res.locals.session, false);
  logoutAll: Handler = (_, res) =>
    this.identity.logout(res.locals.session, true);
}
