import { selectedMatches } from "./series.js";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import { connected } from "../infra.js";
import { ApiError } from "../shared/api-error.js";
import type { Config } from "./config.js";
import { match, player } from "./provider.js";
import { createHash } from "node:crypto";

export const view = <T extends z.ZodType>(data: T) =>
    z.object({
        value: data.nullable(),
        lastUpdatedAt: z.iso.datetime().nullable(),
        stale: z.boolean(),
    });
export const members = z.array(z.object({ team: z.string(), player }));
export type CricketCache = {
    get: (key: string) => Promise<string | null>;
    setEx: (key: string, seconds: number, value: string) => Promise<unknown>;
};
export class CricketReads {
    constructor(
        private db: PrismaClient,
        private c: Config,
        private cache: () => Promise<CricketCache> = connected,
    ) {}
    async list(published = true) {
        const picked = await this.db.cricketMatch.findMany({
            where: {
                publication: { not: "ARCHIVED" },
                ...selectedMatches(this.c.ids, published),
                ...(!published && {
                    AND: [
                        {
                            OR: [
                                { seriesId: null },
                                { series: { status: { not: "ARCHIVED" } } },
                            ],
                        },
                    ],
                }),
            },
            select: { id: true },
        });
        const ids = picked.map((m) => m.id);
        const key =
            "fantasyplay:cricket:list:" +
            (published ? "app:" : "admin:") +
            createHash("sha256").update(ids.sort().join(",")).digest("hex");
        let cache: CricketCache | undefined;
        try {
            cache = await this.cache();
            const hit = await cache.get(key);
            if (hit) return z.array(match).parse(JSON.parse(hit));
        } catch {}
        const rows = await this.db.cricketMatch.findMany({
            where: { id: { in: ids } },
            orderBy: { id: "asc" },
            select: { summary: true },
        });
        const data = rows.map((r) => match.parse(r.summary));
        try {
            await cache?.setEx(key, this.c.ttl, JSON.stringify(data));
        } catch {}
        return data;
    }
    async read(
        id: string,
        part: "summary" | "players" | "scorecard",
        published = true,
    ) {
        const visible = await this.db.cricketMatch.findFirst({
            where: {
                AND: [{ id }, selectedMatches(this.c.ids, published)],
            },
            select: { id: true, squadAt: true },
        });
        if (!visible)
            throw new ApiError(404, "NOT_FOUND", "Match not selected");
        const key =
            "fantasyplay:cricket:v1:" +
            id +
            ":" +
            part +
            (part === "players"
                ? ":" + (visible.squadAt?.getTime() ?? "pending")
                : "");
        const interval =
            this.c.intervals[
                part === "scorecard"
                    ? "match_scorecard"
                    : part === "players"
                      ? "match_squad"
                      : "match_info"
            ];
        type Snapshot = {
            value: unknown;
            lastUpdatedAt: string | null;
            finalized: boolean;
        };
        const present = (s: Snapshot) => ({
            value: s.value,
            lastUpdatedAt: s.lastUpdatedAt,
            stale:
                !s.lastUpdatedAt ||
                (!s.finalized &&
                    Date.now() - Date.parse(s.lastUpdatedAt) > interval),
        });
        let cache: CricketCache | undefined;
        try {
            cache = await this.cache();
            const hit = await cache.get(key);
            if (hit) return present(JSON.parse(hit));
        } catch {
            /* PostgreSQL holds the latest successful snapshot. */
        }
        const row = await this.db.cricketMatch.findUnique({
            where: { id },
            include: {
                members: {
                    where: part === "players" ? {} : { playerId: { in: [] } },
                    include: { player: true },
                    orderBy: { playerId: "asc" },
                },
            },
        });
        if (!row)
            throw new ApiError(404, "NOT_FOUND", "Match has not been imported");
        let value: unknown = row.summary,
            at: Date | null = row.updatedAt;
        if (part === "players") {
            at = row.squadAt;
            value = at
                ? row.members.map((m) => ({
                      team: m.team,
                      player: m.player.profile,
                  }))
                : null;
        }
        if (part === "scorecard") {
            at = row.scoreAt;
            value = row.scorecard;
        }
        const snapshot = {
            value,
            lastUpdatedAt: at?.toISOString() ?? null,
            finalized: row.finalized,
        };
        try {
            await cache?.setEx(key, this.c.ttl, JSON.stringify(snapshot));
        } catch {
            /* The read still succeeds. */
        }
        return present(snapshot);
    }
}
