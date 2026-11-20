import type { Route, Handler } from "../shared/route.js";
import type { AuthController } from "./auth.controller.js";
import {
  phoneInput,
  verifyInput,
  refreshInput,
  tokens,
} from "./auth.validation.js";
import { profile } from "../user/user.validation.js";
export function registerAuth(route: Route, c: AuthController, me: Handler) {
  for (const action of ["send-otp", "resend-otp"])
    route(
      "post",
      "/auth/" + action,
      "Verification code requested",
      { input: phoneInput, status: 202, example: { phone: "+12025550123" } },
      c.challenge,
    );
  route(
    "post",
    "/auth/verify-otp",
    "Verify code and start a session",
    {
      input: verifyInput,
      output: tokens.extend({ user: profile }),
      example: { phone: "+12025550123", code: "123456" },
    },
    c.verify,
  );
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
  const auth = { protected: true };

  route("post", "/auth/logout", "Revoke current session", auth, c.logout);
  route("post", "/auth/logout-all", "Revoke all sessions", auth, c.logoutAll);
  route(
    "get",
    "/auth/me",
    "Read current profile",
    { ...auth, output: profile },
    me,
  );
}
