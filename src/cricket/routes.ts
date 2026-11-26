import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import type { Route } from "../shared/route.js";
import { cricketConfig } from "./config.js";
import { CricketReads, members, view, type CricketCache } from "./reads.js";
import { match, scorecard, id } from "./provider.js";
import { command, enqueue, usage } from "./sync.js";
export function registerCricket(
    route: Route,
    db: PrismaClient,
    cache?: () => Promise<CricketCache>,
) {
    const c = cricketConfig(),
        reads = new CricketReads(db, c, cache);
    route(
        "get",
        "/matches",
        "List imported, selected cricket matches",
        { cricket: true, output: z.array(match) },
        () => reads.list(),
    );
    const endpoints = [
        ["", "summary", match, "Read selected match details"],
        [
            "/players",
            "players",
            members,
            "Read the saved match squad and player profiles",
        ],
        [
            "/scorecard",
            "scorecard",
            scorecard,
            "Read the last successful scorecard",
        ],
    ] as const;
    for (const [suffix, part, result, summary] of endpoints) {
        route(
            "get",
            "/matches/:id" + suffix,
            summary,
            {
                cricket: true,
                output: view(result),
                description:
                    "Reads saved cricket data. A null value indicates coverage is not yet available. lastUpdatedAt is UTC and stale indicates the refresh interval has elapsed.",
            },
            (req) => reads.read(id.parse(req.params.id), part),
        );
    }
    route(
        "post",
        "/admin/cricket/sync",
        "Queue a selected cricket import or refresh",
        {
            cricket: true,
            permission: "match.write",
            input: command,
            example: {
                endpoint: "match_scorecard",
                id: "00000000-0000-4000-8000-000000000001",
            },
            output: z.object({ key: z.string() }),
            status: 202,
            description:
                "Queue one deduplicated worker job. Match endpoints require a selected provider UUID. List endpoints accept a page offset and import only selected IDs. Points require an explicit ruleset and never run automatically.",
        },
        (req) => enqueue(db, c, req.body),
    );
    const count = z.number().int(),
        optional = count.nullable();
    route(
        "get",
        "/admin/cricket/usage",
        "Read the cricket request budget and usage",
        {
            cricket: true,
            permission: "match.write",
            output: z.object({
                day: z.string(),
                resetsAt: z.iso.datetime(),
                budget: count,
                remaining: count,
                charged: count,
                outboundAttempts: count,
                reportedHits: optional,
                reportedLimit: optional,
                credits: optional,
                attempts: z.array(
                    z.object({
                        endpoint: z.string(),
                        scope: z.string(),
                        outcome: z.string(),
                        count,
                        cost: count,
                    }),
                ),
            }),
        },
        () => usage(db, c),
    );
}
