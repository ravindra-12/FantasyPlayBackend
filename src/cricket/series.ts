import type { Prisma, PrismaClient } from "@prisma/client";
import { z } from "zod";
import type { Route } from "../shared/route.js";
import { ApiError } from "../shared/api-error.js";
import { id, match } from "./provider.js";

export function selectedMatches(
    ids: string[],
    published = false,
): Prisma.CricketMatchWhereInput {
    return {
        OR: [{ dashboardSelected: true }, { id: { in: ids } }],
        ...(published
            ? {
                  publication: "ACTIVE",
                  series: { status: "ACTIVE" },
                  ...fantasy,
              }
            : {}),
    };
}
const fantasy = { summary: { path: ["fantasyEnabled"], equals: true } };
export async function linkSeries(
    tx: Prisma.TransactionClient,
    summary: { series_id?: string; seriesName?: string },
) {
    if (!summary.series_id) return {};
    const id = summary.series_id;
    await tx.cricketCatalogSeries.upsert({
        where: { id },
        create: { id, name: summary.seriesName || id },
        update: {},
    });
    return { seriesId: id };
}
const status = z.enum(["DRAFT", "ACTIVE", "INACTIVE", "ARCHIVED"]);
const transitions = z.enum(["activate", "deactivate", "archive", "restore"]);
export function registerSeries(route: Route, db: PrismaClient, ids: string[]) {
    const admin = { cricket: true, permission: "match.write" };
    const selected = selectedMatches(ids);
    const published = selectedMatches(ids, true);
    const included = { ...selected, publication: { not: "ARCHIVED" as const } };
    const publication = z.enum(["ACTIVE", "INACTIVE", "ARCHIVED"]);
    route(
        "get",
        "/admin/cricket/match-publications",
        "List imported matches and their publication settings",
        { ...admin, output: z.array(match.extend({ publication })) },
        async () => {
            const rows = await db.cricketMatch.findMany({
                where: selected,
                select: { summary: true, publication: true },
                orderBy: { id: "asc" },
            });
            return rows.map((row) => ({
                ...match.parse(row.summary),
                publication: row.publication,
            }));
        },
    );
    route(
        "post",
        "/admin/cricket/matches/:id/status",
        "Activate, deactivate, remove or restore one imported match",
        {
            ...admin,
            input: z.strictObject({ action: transitions }),
            example: { action: "deactivate" },
            output: z.object({ id, publication }),
            description:
                "Restore returns an archived match to inactive. Public reads also require an active series and fantasy coverage. Archived matches must be restored before activation.",
        },
        async (req) => {
            const matchId = id.parse(req.params.id),
                action = transitions.parse(req.body.action);
            return db.$transaction(async (tx) => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(491726134)`;
                const where = { AND: [selected, { id: matchId }] };
                const row = await tx.cricketMatch.findFirst({
                    where,
                    select: { id: true, publication: true },
                });
                if (!row)
                    throw new ApiError(
                        404,
                        "NOT_FOUND",
                        "Imported match not found",
                    );
                const target = (
                    {
                        activate: "ACTIVE",
                        deactivate: "INACTIVE",
                        archive: "ARCHIVED",
                        restore: "INACTIVE",
                    } as const
                )[action];
                if (row.publication === target) return row;
                if (
                    (row.publication === "ARCHIVED" && action !== "restore") ||
                    (row.publication !== "ARCHIVED" && action === "restore")
                )
                    throw new ApiError(
                        409,
                        "INVALID_STATUS",
                        "Restore a removed match before changing its status",
                    );
                if (action === "archive")
                    await tx.cricketJob.updateMany({
                        where: {
                            key: { contains: ":" + matchId + ":" },
                            requested: true,
                            NOT: { key: { startsWith: "series_info:" } },
                        },
                        data: { requested: false },
                    });
                return tx.cricketMatch.update({
                    where: { id: matchId },
                    data: { publication: target },
                    select: { id: true, publication: true },
                });
            });
        },
    );
    const identity = z.object({ id, name: z.string() });
    route(
        "get",
        "/series",
        "List active fantasy series for the app",
        {
            cricket: true,
            output: z.array(identity.extend({ matchCount: z.number() })),
        },
        async () => {
            const rows = await db.cricketCatalogSeries.findMany({
                where: { status: "ACTIVE", matches: { some: published } },
                select: {
                    id: true,
                    name: true,
                    _count: { select: { matches: { where: published } } },
                },
                orderBy: { name: "asc" },
            });
            return rows.map(({ id, name, _count }) => ({
                id,
                name,
                matchCount: _count.matches,
            }));
        },
    );
    route(
        "get",
        "/admin/cricket/series",
        "Manage imported series, including archived series",
        {
            ...admin,
            output: z.array(
                identity.extend({
                    status,
                    matchCount: z.number(),
                    fantasyCount: z.number(),
                }),
            ),
        },
        async () => {
            const rows = await db.cricketCatalogSeries.findMany({
                where: { matches: { some: selected } },
                select: {
                    id: true,
                    name: true,
                    status: true,
                    matches: { where: included, select: { summary: true } },
                },
                orderBy: { name: "asc" },
            });
            return rows.map(({ matches, ...s }) => ({
                ...s,
                matchCount: matches.length,
                fantasyCount: matches.filter(
                    (m) =>
                        (m.summary as { fantasyEnabled?: boolean })
                            .fantasyEnabled === true,
                ).length,
            }));
        },
    );
    route(
        "post",
        "/admin/cricket/series/:id/status",
        "Change publication status of an imported series",
        {
            ...admin,
            input: z.strictObject({ action: transitions }),
            example: { action: "activate" },
            output: identity.extend({ status }),
            description:
                "Activate a draft or inactive series with fantasy coverage. Deactivate hides it. Archive removes it from the default directory. Restore returns it to draft. Invalid transitions return 409.",
        },
        async (req) => {
            const seriesId = id.parse(req.params.id);
            const action = transitions.parse(req.body.action);
            return db.$transaction(async (tx) => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(491726134)`;
                const row = await tx.cricketCatalogSeries.findFirst({
                    where: { id: seriesId, matches: { some: selected } },
                    select: { id: true, name: true, status: true },
                });
                if (!row)
                    throw new ApiError(
                        404,
                        "NOT_FOUND",
                        "Imported series not found",
                    );
                const target = (
                    {
                        activate: "ACTIVE",
                        deactivate: "INACTIVE",
                        archive: "ARCHIVED",
                        restore: "DRAFT",
                    } as const
                )[action];
                if (row.status === target) return row;
                if (
                    (action === "restore" && row.status !== "ARCHIVED") ||
                    (action === "deactivate" && row.status !== "ACTIVE") ||
                    (action === "activate" && row.status === "ARCHIVED")
                )
                    throw new ApiError(
                        409,
                        "INVALID_STATUS",
                        "This action is unavailable for the current series status",
                    );
                if (
                    action === "activate" &&
                    !(await tx.cricketMatch.count({
                        where: { ...included, ...fantasy, seriesId },
                    }))
                )
                    throw new ApiError(
                        409,
                        "NO_FANTASY_MATCHES",
                        "Import a fantasy-enabled match before activating the series",
                    );
                return tx.cricketCatalogSeries.update({
                    where: { id: seriesId },
                    data: { status: target },
                    select: { id: true, name: true, status: true },
                });
            });
        },
    );
}
