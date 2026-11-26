import type { Route } from "../shared/route.js";
import type { PrismaClient } from "@prisma/client";
import { ApiError } from "../shared/api-error.js";
import { z } from "zod";
export function registerHealth(
    route: Route,
    db: PrismaClient,
    redisReady: () => Promise<void>,
) {
    route(
        "get",
        "/health",
        "Process is alive",
        { output: z.object({ status: z.string() }) },
        () => ({ status: "ok" }),
    );
    route(
        "get",
        "/ready",
        "Database and Redis are ready",
        { output: z.object({ status: z.string() }) },
        async () => {
            try {
                await Promise.all([db.$queryRaw`SELECT 1`, redisReady()]);
            } catch {
                throw new ApiError(
                    503,
                    "NOT_READY",
                    "Dependencies unavailable",
                );
            }
            return { status: "ready" };
        },
    );
}
