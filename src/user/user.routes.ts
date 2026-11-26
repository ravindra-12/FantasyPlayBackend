import type { Route } from "../shared/route.js";
import { z } from "zod";
import { profile, settings, updateProfile } from "./user.validation.js";
import type { UserController } from "./user.controller.js";
export function registerUsers(route: Route, c: UserController) {
    const auth = { protected: true };
    route(
        "get",
        "/users/profile",
        "Read current profile",
        { ...auth, output: profile },
        c.profile,
    );
    route(
        "patch",
        "/users/profile",
        "Update display name",
        {
            ...auth,
            input: updateProfile,
            example: { name: "Sam" },
            output: profile,
        },
        c.updateProfile,
    );
    for (const method of ["get", "patch"] as const)
        route(
            method,
            "/users/settings",
            method === "get"
                ? "Read notification preferences"
                : "Update notification preferences",
            {
                ...auth,
                input: method === "patch" ? settings : undefined,
                output: settings,
                example: { notificationsEnabled: false },
            },
            method === "get" ? c.settings : c.updateSettings,
        );
    route(
        "post",
        "/users/avatar",
        "Store a JPEG, PNG or WebP avatar up to 2 MiB",
        { ...auth, file: true },
        c.storeAvatar,
    );
    route(
        "get",
        "/users/avatar",
        "Read current avatar",
        { ...auth, image: true },
        c.readAvatar,
    );
    // Participation starts when the contest module is introduced in Phase E.
    route(
        "get",
        "/users/stats",
        "Read participation totals",
        {
            ...auth,
            output: z.object({
                matchesPlayed: z.number(),
                contestsJoined: z.number(),
            }),
        },
        c.stats,
    );
    route(
        "get",
        "/users/match-history",
        "List participated matches",
        { ...auth, paged: true, output: z.array(z.object({})) },
        c.history,
    );
    route(
        "delete",
        "/users/account",
        "Request account deletion and revoke sessions",
        { ...auth, status: 202 },
        c.deleteAccount,
    );
}
