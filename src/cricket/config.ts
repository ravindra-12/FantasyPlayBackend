import { z } from "zod";
import { schemas, type Endpoint } from "./provider.js";
export function cricketConfig(env: NodeJS.ProcessEnv = process.env) {
    const integer = (
        name: string,
        fallback: number,
        min: number,
        max = 2147483647,
    ) =>
        z.coerce
            .number()
            .int()
            .min(min)
            .max(max)
            .parse(env[name] || fallback);
    const ids = (env.CRICKET_MATCH_IDS ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((s) => z.uuid().parse(s).toLowerCase());
    const costs = {} as Record<Endpoint, number>;
    const intervals = {} as Record<Endpoint, number>;
    for (const endpoint of Object.keys(schemas) as Endpoint[]) {
        costs[endpoint] = integer(
            "CRICKET_COST_" + endpoint.toUpperCase(),
            1,
            1,
        );
        intervals[endpoint] =
            1000 *
            integer(
                "CRICKET_INTERVAL_" + endpoint.toUpperCase(),
                integer("CRICKET_POLL_SECONDS", 300, 1),
                1,
                86400,
            );
    }
    return {
        ids: [...new Set(ids)],
        costs,
        intervals,
        budget: integer("CRICKET_DAILY_BUDGET", 0, 0),
        resetMinute: integer("CRICKET_RESET_MINUTE_UTC", 0, 0, 1439),
        ttl: integer("CRICKET_CACHE_SECONDS", 60, 1, 86400),
        reconcileMs: integer("CRICKET_RECONCILE_SECONDS", 300, 1, 86400) * 1000,
        queueMs: integer("CRICKET_QUEUE_SECONDS", 5, 1, 86400) * 1000,
        tickMs: integer("CRICKET_WORKER_SECONDS", 300, 1, 86400) * 1000,
    };
}
export type Config = ReturnType<typeof cricketConfig>;
export function budgetWindow(now: Date, minute: number) {
    const start = new Date(now.valueOf() - minute * 60000)
        .toISOString()
        .slice(0, 10);
    return {
        day: start,
        end: new Date(Date.parse(start) + 86400000 + minute * 60000),
    };
}
