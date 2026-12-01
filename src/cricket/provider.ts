import { z } from "zod";

export const id = z.uuid();
const name = z.string().min(1);
const person = z.object({ id, name });
export const player = person.extend({
    role: z.string().nullish(),
    country: z.string().nullish(),
    battingStyle: z.string().nullish(),
    bowlingStyle: z.string().nullish(),
    dateOfBirth: z.string().nullish(),
    playerImg: z.string().nullish(),
});
export const match = person.extend({
    status: name,
    teams: z.array(name),
    matchType: name.optional(),
    venue: z.string().nullish(),
    dateTimeGMT: z.string().optional(),
    series_id: id.optional(),
    seriesName: z.string().optional(),
    fantasyEnabled: z.boolean().optional(),
    matchStarted: z.boolean().optional(),
    matchEnded: z.boolean().optional(),
    matchWinner: z.string().nullish(),
    score: z
        .array(
            z.object({
                r: z.number(),
                w: z.number(),
                o: z.number(),
                inning: name,
            }),
        )
        .optional(),
});
export const squad = z.array(
    z.object({ teamName: name, players: z.array(player) }),
);
const stats = z.record(
    z.string(),
    z.union([z.string(), z.number(), z.boolean(), z.null(), person]),
);
export const scorecard = match.extend({
    scorecard: z.array(
        z.object({
            inning: name,
            batting: z.array(stats),
            bowling: z.array(stats),
            catching: z.array(stats).optional(),
            extras: stats.optional(),
            totals: stats.optional(),
        }),
    ),
});
const pointsRow = person.extend({ points: z.number() });
export const points = z.object({
    innings: z.array(
        z.object({
            inning: name,
            batting: z.array(pointsRow),
            bowling: z.array(pointsRow),
            catching: z.array(pointsRow),
        }),
    ),
    totals: z.array(pointsRow),
});
export type MatchPoints = z.infer<typeof points>;
export const series = person;
export const seriesInfo = z.object({ info: series, matchList: z.array(match) });
export const schemas = {
    series: z.array(series),
    series_info: seriesInfo,
    matches: z.array(match),
    currentMatches: z.array(match),
    match_info: match,
    match_squad: squad,
    match_scorecard: scorecard,
    match_points: points,
};
export type Endpoint = keyof typeof schemas;
export type Payload<E extends Endpoint> = z.infer<(typeof schemas)[E]>;
const quotaSchema = z.object({
    hitsToday: z.number().int().nonnegative().optional(),
    hitsLimit: z.number().int().nonnegative().optional(),
    credits: z.number().int().optional(),
    ruleset: z.number().int().optional(),
});
export type Quota = z.infer<typeof quotaSchema>;
export class ProviderError extends Error {
    constructor(
        readonly kind:
            "quota" | "throttled" | "transient" | "invalid" | "denied",
        readonly quota: Quota = {},
        readonly retryMs = 0,
    ) {
        super("Cricket provider request failed: " + kind);
    }
}
export class CricApi {
    constructor(
        private key: string,
        private transport: typeof fetch = fetch,
        private base = "https://api.cricapi.com/v1",
    ) {
        if (!key || base.replace(/\/$/, "") !== "https://api.cricapi.com/v1")
            throw Error("Invalid cricket provider configuration");
    }
    async request<E extends Endpoint>(
        endpoint: E,
        scope: string,
        ruleset = 0,
    ): Promise<{ data: Payload<E>; quota: Quota }> {
        const url = new URL(this.base.replace(/\/$/, "") + "/" + endpoint);
        if (
            endpoint === "series" ||
            endpoint === "matches" ||
            endpoint === "currentMatches"
        )
            url.searchParams.set(
                "offset",
                String(z.coerce.number().int().nonnegative().parse(scope)),
            );
        else url.searchParams.set("id", id.parse(scope));
        if (endpoint === "match_points")
            url.searchParams.set(
                "ruleset",
                String(z.number().int().nonnegative().parse(ruleset)),
            );
        url.searchParams.set("apikey", this.key);
        let res: Response;
        let body;
        try {
            res = await this.transport(url, {
                signal: AbortSignal.timeout(10000),
                redirect: "error",
            });
            body = await res.json().catch(() => null);
        } catch {
            throw new ProviderError("transient");
        }
        const quota = quotaSchema.safeParse(body?.info).data ?? {};
        const retry = res.headers.get("Retry-After");
        const ms =
            retry &&
            (/^\d+$/.test(retry)
                ? Number(retry) * 1000
                : Date.parse(retry) - Date.now());
        const delay = Math.max(0, Number(ms) || 0);
        if (
            /quota|hits? limit|daily limit|out of hits|out of credits/i.test(
                String(body?.reason),
            ) ||
            (res.status === 429 && !delay)
        )
            throw new ProviderError("quota", quota, delay);
        if (res.status === 429)
            throw new ProviderError("throttled", quota, delay);
        if (!res.ok || body?.status !== "success")
            throw new ProviderError(
                [401, 403].includes(res.status) ? "denied" : "transient",
                quota,
                delay,
            );
        const result = schemas[endpoint].safeParse(body.data);
        if (
            !result.success ||
            (endpoint === "series_info" && body.data.info.id !== scope) ||
            JSON.stringify(result.data).includes(this.key) ||
            ((endpoint === "match_info" || endpoint === "match_scorecard") &&
                body.data.id !== scope) ||
            (endpoint === "match_points" &&
                quota.ruleset !== undefined &&
                quota.ruleset !== ruleset)
        )
            throw new ProviderError("invalid", quota);
        return { data: result.data as Payload<E>, quota };
    }
    matchPoints(matchId: string, ruleset: number) {
        return this.request("match_points", matchId, ruleset);
    }
}
