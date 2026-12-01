import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import type { Route } from "./shared/route.js";
import { ApiError } from "./shared/api-error.js";
import { selectedMatches } from "./cricket/series.js";
import { cricketConfig } from "./cricket/config.js";
import { match } from "./cricket/provider.js";
const tier = z.strictObject({
    fromRank: z.number().int().positive(),
    toRank: z.number().int().positive(),
    reward: z.string().trim().min(1).max(200),
});
const input = z
    .strictObject({
        matchId: z.uuid(),
        name: z.string().trim().min(1).max(120),
        description: z.string().trim().max(1000),
        capacity: z.number().int().min(1).max(1000000),
        entriesPerUser: z.number().int().positive(),
        reward: z.string().trim().max(200).default(""),
        rewardTiers: z.array(tier).default([]).describe("Inclusive rank ranges in ascending order. Each winner in a range receives the specified reward."),
        deadline: z.iso.datetime(),
    })
    .refine((c) => c.entriesPerUser <= c.capacity, {
        message: "Entries per user exceed capacity",
        path: ["entriesPerUser"],
    }).superRefine(({rewardTiers,capacity},ctx)=>{
        let previousEnd=0;
        for(const [i,t] of rewardTiers.entries()){
            if(t.fromRank<=previousEnd || t.toRank<t.fromRank || t.toRank>capacity)
                ctx.addIssue({code:"custom",path:["rewardTiers",i],message:"Use ascending, non-overlapping ranks within contest capacity."});
            previousEnd=t.toRank;
        }
    });
const output = input.safeExtend({
    id: z.uuid(),
    published: z.boolean(),
    closed: z.boolean(),
    matchName: z.string(),
});
const include = { match: { select: { summary: true } } } as const;
type Row = Awaited<ReturnType<PrismaClient["contest"]["findFirstOrThrow"]>> & {
    match: { summary: unknown };
};
function present({ match: fixture, createdAt, ...row }: Row) {
    return {
        ...row,
        deadline: row.deadline.toISOString(),
        closed:
            +row.deadline <= Date.now() || !acceptingEntries(fixture.summary),
        matchName: match.parse(fixture.summary).name,
    };
}
function acceptingEntries(summary: unknown) {
    const m = match.parse(summary),
        t = m.dateTimeGMT?.trim();
    const start = t
        ? Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(t) ? t : t + "Z")
        : NaN;
    return (
        !m.matchStarted && !m.matchEnded && !m.matchWinner && start > Date.now()
    );
}
export function registerContests(route: Route, db: PrismaClient) {
    const admin = { permission: "contest.write" },
        ids = cricketConfig().ids;
    const visible = () => ({
        published: true,
        deadline: { gt: new Date() },
        match: selectedMatches(ids, true),
    });
    route(
        "get",
        "/contests",
        "List open free contests on published fantasy matches",
        { output: z.array(output) },
        async () =>
            (
                await db.contest.findMany({
                    where: visible(),
                    include,
                    orderBy: { deadline: "asc" },
                })
            )
                .filter((c) => acceptingEntries(c.match.summary))
                .map(present),
    );
    route(
        "get",
        "/contests/:id",
        "Read an open free contest",
        { output },
        async (req) => {
            const row = await db.contest.findFirst({
                where: { ...visible(), id: z.uuid().parse(req.params.id) },
                include,
            });
            if (!row || !acceptingEntries(row.match.summary))
                throw new ApiError(404, "NOT_FOUND", "Contest unavailable");
            return present(row);
        },
    );
    route(
        "get",
        "/admin/contests",
        "List saved free contests",
        { ...admin, output: z.array(output) },
        async () =>
            (
                await db.contest.findMany({
                    include,
                    orderBy: { createdAt: "desc" },
                })
            ).map(present),
    );
    route(
        "post",
        "/admin/contests",
        "Create a draft free contest",
        { ...admin, input, output, status: 201 },
        async (req) => {
            const data = input.parse(req.body),
                deadline = new Date(data.deadline);
            const fixture = await db.cricketMatch.findFirst({
                where: {
                    AND: [
                        selectedMatches(ids),
                        {
                            id: data.matchId,
                            publication: { not: "ARCHIVED" },
                            OR: [
                                { seriesId: null },
                                { series: { status: { not: "ARCHIVED" } } },
                            ],
                        },
                    ],
                },
            });
            if (!fixture)
                throw new ApiError(
                    404,
                    "NOT_FOUND",
                    "Choose a current imported match",
                );
            const m = match.parse(fixture.summary);
            const time = m.dateTimeGMT?.trim();
            const starts = time
                ? Date.parse(
                      /(?:Z|[+-]\d{2}:?\d{2})$/i.test(time) ? time : time + "Z",
                  )
                : NaN;
            if (
                +deadline <= Date.now() ||
                !Number.isFinite(starts) ||
                +deadline > starts ||
                m.matchStarted ||
                m.matchEnded
            )
                throw new ApiError(
                    409,
                    "INVALID_DEADLINE",
                    "Choose a future deadline at or before match start",
                );
            return present(
                await db.contest.create({
                    data: { ...data, deadline },
                    include,
                }),
            );
        },
    );
    route(
        "post",
        "/admin/contests/:id/publication",
        "Publish or withdraw a free contest",
        { ...admin, input: z.strictObject({ published: z.boolean() }), output },
        async (req) => {
            const id = z.uuid().parse(req.params.id),
                published = req.body.published as boolean;
            return db.$transaction(async (tx) => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(491726134)`;
                const row = await tx.contest.findUnique({
                    where: { id },
                    include,
                });
                if (!row)
                    throw new ApiError(404, "NOT_FOUND", "Contest unavailable");
                if (
                    published &&
                    (+row.deadline <= Date.now() ||
                        !acceptingEntries(row.match.summary) ||
                        !(await tx.cricketMatch.findFirst({
                            where: {
                                id: row.matchId,
                                ...selectedMatches(ids, true),
                            },
                        })))
                )
                    throw new ApiError(
                        409,
                        "CONTEST_UNAVAILABLE",
                        "Activate the fantasy match and its series, and publish before the deadline",
                    );
                return present(
                    await tx.contest.update({
                        where: { id },
                        data: { published },
                        include,
                    }),
                );
            });
        },
    );
}
