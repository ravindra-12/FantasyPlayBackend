import { linkSeries } from "./series.js";
import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import type { Route } from "../shared/route.js";
import { ApiError } from "../shared/api-error.js";
import { series, seriesInfo, match, id, points } from "./provider.js";
import { enqueue, usage } from "./sync.js";
import { budgetWindow, type Config } from "./config.js";

const options = { cricket: true, permission: "match.write" };
const pageInput = z.strictObject({
    endpoint: z.enum(["matches", "currentMatches"]),
    offset: z.number().int().nonnegative(),
});
const pageKey = (p: z.infer<typeof pageInput>) =>
    [p.endpoint, p.offset, 0].join(":");
const optionsInput = z.strictObject({
    details: z.boolean().default(false),
    ids: z.array(id).min(1).max(500),
    squad: z.boolean(),
    scorecard: z.boolean(),
    ruleset: z.number().int().min(0).optional(),
    follow: z.boolean(),
});
const input = z.union([
    optionsInput.extend({ seriesId: id }),
    optionsInput.extend({ page: pageInput }),
]);
const catalogCommand = z.discriminatedUnion("endpoint", [
    z.strictObject({
        endpoint: z.enum(["series", "matches", "currentMatches"]),
        offset: z.number().int().nonnegative(),
    }),
    z.strictObject({ endpoint: z.literal("series_info"), id }),
]);
const root = "/admin/cricket/catalog";
export function registerImports(route: Route, db: PrismaClient, c: Config) {
    route(
        "post",
        root + "/page",
        "Read a saved match discovery page",
        {
            ...options,
            input: pageInput,
            output: z.object({
                loaded: z.boolean(),
                savedAt: z.iso.datetime().nullable(),
                fixtures: z.array(match.extend({ imported: z.boolean() })),
            }),
        },
        async (req) => {
            const row = await db.cricketCatalogPage.findUnique({
                where: { key: pageKey(pageInput.parse(req.body)) },
            });
            const fixtures = z.array(match).parse(row?.fixtures ?? []);
            const imported = await db.cricketMatch.findMany({
                where: {
                    id: { in: fixtures.map((m) => m.id) },
                    OR: [{ dashboardSelected: true }, { id: { in: c.ids } }],
                },
                select: { id: true },
            });
            const picked = new Set(imported.map((m) => m.id));
            return {
                loaded: !!row,
                savedAt: row?.fetchedAt.toISOString() ?? null,
                fixtures: fixtures.map((m) => ({
                    ...m,
                    imported: picked.has(m.id),
                })),
            };
        },
    );
    route(
        "post",
        root + "/points",
        "Read saved fantasy points for a match and ruleset",
        {
            ...options,
            input: z.strictObject({ id, ruleset: z.number().int().min(0) }),
            output: z.object({
                points: points.nullable(),
                pointsAt: z.string().nullable(),
            }),
        },
        async (req) => {
            const matchId = req.body.id as string;
            if (
                !c.ids.includes(matchId) &&
                !(await db.cricketMatch.findFirst({
                    where: { id: matchId, dashboardSelected: true },
                    select: { id: true },
                }))
            )
                throw new ApiError(404, "NOT_FOUND", "Match is not imported");
            const saved = await db.cricketJob.findUnique({
                where: {
                    key: ["match_points", matchId, req.body.ruleset].join(":"),
                },
                select: { points: true, pointsAt: true },
            });
            return saved ?? { points: null, pointsAt: null };
        },
    );
    route(
        "post",
        root + "/budget",
        "Set today's total cricket allowance (super admin)",
        {
            ...options,
            permission: "admin.create",
            input: z.strictObject({
                budget: z.number().int().min(0).max(2147483647),
            }),
            output: z.object({ budget: z.number() }),
        },
        async (req) => {
            const budget = req.body.budget as number;
            if (c.budget && budget > c.budget)
                throw new ApiError(
                    409,
                    "BUDGET_LIMIT",
                    "Allowance exceeds the server daily cap",
                );
            await db.$transaction(async (tx) => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(491726134)`;
                const { day } = budgetWindow(new Date(), c.resetMinute);
                await tx.cricketDay.upsert({
                    where: { day },
                    create: { day, adminBudget: budget },
                    update: { adminBudget: budget },
                });
            });
            return { budget };
        },
    );
    route(
        "get",
        root,
        "Browse saved provider series and discovery progress",
        {
            ...options,
            output: z.object({
                series: z.array(
                    series.extend({ refreshedAt: z.string().nullable() }),
                ),
                jobs: z.array(
                    z.object({
                        key: z.string(),
                        failures: z.number(),
                        due: z.string(),
                    }),
                ),
                budget: z.number(),
                remaining: z.number(),
                pageCosts: z.object({
                    matches: z.number(),
                    currentMatches: z.number(),
                    series: z.number(),
                    series_info: z.number(),
                }),
            }),
        },
        async () => {
            const [entries, jobs, quota] = await Promise.all([
                db.cricketCatalogSeries.findMany({
                    select: { id: true, name: true, refreshedAt: true },
                    orderBy: { name: "asc" },
                }),
                db.cricketJob.findMany({
                    where: {
                        requested: true,
                        OR: [
                            { key: { startsWith: "matches:" } },
                            { key: { startsWith: "currentMatches:" } },
                            { key: { startsWith: "series:" } },
                            { key: { startsWith: "series_info:" } },
                        ],
                    },
                    select: { key: true, failures: true, due: true },
                }),
                usage(db, c),
            ]);
            return {
                series: entries,
                jobs,
                budget: quota.budget,
                remaining: quota.remaining,
                pageCosts: {
                    matches: c.costs.matches,
                    currentMatches: c.costs.currentMatches,
                    series: c.costs.series,
                    series_info: c.costs.series_info,
                },
            };
        },
    );
    route(
        "post",
        root + "/discover",
        "Queue one provider catalog page or series schedule",
        {
            ...options,
            input: catalogCommand,
            output: z.object({ key: z.string() }),
            status: 202,
        },
        async (req) => {
            const job = catalogCommand.parse(req.body);
            if ((await usage(db, c)).remaining < c.costs[job.endpoint])
                throw new ApiError(
                    409,
                    "BUDGET_UNAVAILABLE",
                    "Set a daily cricket budget with available units before fetching provider data.",
                );
            return enqueue(db, c, job);
        },
    );
    route(
        "post",
        root + "/file",
        "Load a saved CricAPI series_info response into the admin catalog",
        { ...options, input: seriesInfo, output: series },
        async (req) => {
            const entry = seriesInfo.parse(req.body);
            if (
                process.env.CRICK_API_KEY &&
                JSON.stringify(entry).includes(process.env.CRICK_API_KEY)
            )
                throw new ApiError(
                    400,
                    "INVALID_FILE",
                    "Remove provider credentials from the file",
                );
            await db.cricketCatalogSeries.upsert({
                where: { id: entry.info.id },
                create: {
                    ...entry.info,
                    fixtures: entry.matchList,
                    refreshedAt: new Date(),
                },
                update: {
                    name: entry.info.name,
                    fixtures: entry.matchList,
                    refreshedAt: new Date(),
                },
            });
            return entry.info;
        },
    );
    route(
        "get",
        root + "/series/:id",
        "Read catalog fixtures available for selection",
        {
            ...options,
            output: z.object({
                series: series,
                savedAt: z.iso.datetime().nullable(),
                fixtures: z.array(match.extend({ imported: z.boolean() })),
                loaded: z.boolean(),
            }),
        },
        async (req) => {
            const entry = await db.cricketCatalogSeries.findUnique({
                where: { id: id.parse(req.params.id) },
            });
            if (!entry)
                throw new ApiError(404, "NOT_FOUND", "Series unavailable");
            const fixtures = z.array(match).parse(entry.fixtures ?? []);
            const imported = await db.cricketMatch.findMany({
                where: {
                    id: { in: fixtures.map((m) => m.id) },
                    OR: [{ dashboardSelected: true }, { id: { in: c.ids } }],
                },
                select: { id: true },
            });
            const picked = new Set(imported.map((m) => m.id));
            return {
                series: { id: entry.id, name: entry.name },
                fixtures: fixtures.map((m) => ({
                    ...m,
                    imported: picked.has(m.id),
                })),
                loaded: !!entry.refreshedAt,
                savedAt: entry.refreshedAt?.toISOString() ?? null,
            };
        },
    );
    route(
        "post",
        root + "/import",
        "Import selected fixtures and queue optional fantasy coverage",
        {
            ...options,
            input,
            output: z.object({
                matches: z.number(),
                jobsQueued: z.number(),
                unsupported: z.number(),
            }),
        },
        async (req) => {
            const selection = input.parse(req.body);
            return db.$transaction(
                async (tx) => {
                    await tx.$executeRaw`SELECT pg_advisory_xact_lock(491726134)`;
                    const entry =
                        "seriesId" in selection
                            ? await tx.cricketCatalogSeries.findUnique({
                                  where: { id: selection.seriesId },
                              })
                            : null;
                    const page =
                        "page" in selection
                            ? await tx.cricketCatalogPage.findUnique({
                                  where: { key: pageKey(selection.page) },
                              })
                            : null;
                    const source = entry?.fixtures ?? page?.fixtures;
                    if (!source)
                        throw new ApiError(
                            409,
                            "NO_FIXTURES",
                            "Fetch the selected list or schedule first",
                        );
                    const ids = new Set(selection.ids),
                        fixtures = z
                            .array(match)
                            .parse(source)
                            .filter((m) => ids.has(m.id));
                    if (fixtures.length !== ids.size)
                        throw new ApiError(
                            409,
                            "INVALID_SELECTION",
                            "The series schedule changed. Reload and select the fixtures again.",
                        );
                    const jobs: {
                        key: string;
                        due: Date;
                        requested: boolean;
                    }[] = [];
                    for (const m of fixtures) {
                        const summary = {
                            ...m,
                            ...(entry
                                ? {
                                      series_id: entry.id,
                                      seriesName: entry.name,
                                  }
                                : {}),
                        };
                        const old = await tx.cricketMatch.findUnique({
                            where: { id: m.id },
                            select: { summary: true, publication: true },
                        });
                        if (old?.publication === "ARCHIVED")
                            throw new ApiError(
                                409,
                                "MATCH_ARCHIVED",
                                "Restore the removed match before importing it again",
                            );
                        const merged = match.parse({
                            ...summary,
                            ...(old?.summary as object),
                            ...(entry
                                ? {
                                      series_id: entry.id,
                                      seriesName: entry.name,
                                  }
                                : {}),
                        });
                        const relation = await linkSeries(tx, merged);
                        await tx.cricketMatch.upsert({
                            where: { id: m.id },
                            create: {
                                id: m.id,
                                ...relation,
                                summary: merged,
                                updatedAt:
                                    entry?.refreshedAt ??
                                    page?.fetchedAt ??
                                    new Date(),
                                dashboardSelected: true,
                                follow: selection.follow,
                            },
                            update: {
                                ...relation,
                                summary: merged,
                                dashboardSelected: true,
                                ...(selection.follow ? { follow: true } : {}),
                            },
                        });

                        const add = (endpoint: string, ruleset = 0) =>
                            jobs.push({
                                key: [endpoint, m.id, ruleset].join(":"),
                                due: new Date(0),
                                requested: true,
                            });
                        if (selection.details) add("match_info");
                        if (selection.squad) add("match_squad");
                        if (!m.fantasyEnabled) continue;
                        if (selection.scorecard) add("match_scorecard");
                        if (selection.ruleset !== undefined)
                            add("match_points", selection.ruleset);
                    }
                    const queued = await tx.cricketJob.createMany({
                        data: jobs,
                        skipDuplicates: true,
                    });
                    return {
                        matches: ids.size,
                        jobsQueued: queued.count,
                        unsupported: fixtures.filter((m) => !m.fantasyEnabled)
                            .length,
                    };
                },
                { timeout: 30000 },
            );
        },
    );
}
