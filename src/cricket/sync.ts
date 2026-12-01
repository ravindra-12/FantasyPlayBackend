import { linkSeries } from "./series.js";
import { createHash, randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { connected } from "../infra.js";
import { ApiError } from "../shared/api-error.js";
import { budgetWindow, type Config } from "./config.js";
import {
    CricApi,
    ProviderError,
    match,
    scorecard,
    squad,
    schemas,
    type Endpoint,
    type Quota,
} from "./provider.js";

export const command = z.discriminatedUnion("endpoint", [
    z.strictObject({
        endpoint: z.enum(["series", "matches", "currentMatches"]),
        offset: z.number().int().min(0).default(0),
    }),
    z.strictObject({
        endpoint: z.enum([
            "series_info",
            "match_info",
            "match_squad",
            "match_scorecard",
        ]),
        id: z.uuid(),
    }),
    z.strictObject({
        endpoint: z.literal("match_points"),
        id: z.uuid(),
        ruleset: z.number().int().min(0),
    }),
]);
export type Command = z.infer<typeof command>;
function jobKey(job: Command) {
    return [
        job.endpoint,
        "offset" in job ? job.offset : job.id,
        "ruleset" in job ? job.ruleset : 0,
    ].join(":");
}
function fromKey(key: string): Command {
    const [endpoint, value, ruleset] = key.split(":");
    if (
        endpoint === "series" ||
        endpoint === "matches" ||
        endpoint === "currentMatches"
    )
        return command.parse({ endpoint, offset: Number(value) });
    return command.parse({
        endpoint,
        id: value,
        ...(endpoint === "match_points" ? { ruleset: Number(ruleset) } : {}),
    });
}
async function selected(db: Prisma.TransactionClient, c: Config, job: Command) {
    if (job.endpoint === "series") return true;
    if (job.endpoint === "series_info")
        return !!(await db.cricketCatalogSeries.findUnique({
            where: { id: job.id },
            select: { id: true },
        }));
    if (!("id" in job)) return true;
    const row = await db.cricketMatch.findUnique({
        where: { id: job.id },
        select: { publication: true, dashboardSelected: true },
    });
    return (
        row?.publication !== "ARCHIVED" &&
        (c.ids.includes(job.id) || row?.dashboardSelected === true)
    );
}
export async function enqueue(db: PrismaClient, c: Config, job: Command) {
    return db.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(491726134)`;
        if (!(await selected(tx, c, job)))
            throw new ApiError(
                409,
                "NOT_SELECTED",
                "Configure selected cricket match IDs first",
            );
        const key = jobKey(job);
        await tx.cricketJob.upsert({
            where: { key },
            create: { key, due: new Date(0), requested: true },
            update: { requested: true },
        });
        return { key };
    });
}
function effectiveBudget(c: Config, override?: number | null) {
    return override == null
        ? c.budget
        : c.budget > 0
          ? Math.min(override, c.budget)
          : override;
}
async function dailyBudget(db: PrismaClient, c: Config, now: Date) {
    const { day } = budgetWindow(now, c.resetMinute);
    const row = await db.cricketDay.findUnique({
        where: { day },
        select: { adminBudget: true },
    });
    return effectiveBudget(c, row?.adminBudget);
}
export function allowance(
    c: Config,
    ledger: Prisma.CricketDayGetPayload<{}> | null,
) {
    const budget = effectiveBudget(c, ledger?.adminBudget);
    const spent = Math.max(ledger?.charged ?? 0, ledger?.estimatedHits ?? 0);
    return {
        budget,
        remaining: ledger?.exhausted
            ? 0
            : Math.max(
                  0,
                  Math.min(budget, ledger?.reportedLimit ?? budget) - spent,
              ),
    };
}
export async function usage(db: PrismaClient, c: Config, now = new Date()) {
    const { day, end } = budgetWindow(now, c.resetMinute);
    const [ledger, groups] = await Promise.all([
        db.cricketDay.findUnique({ where: { day } }),
        db.cricketAttempt.groupBy({
            by: ["endpoint", "scope", "outcome"],
            where: { day },
            _count: true,
            _sum: { cost: true },
        }),
    ]);
    return {
        day,
        resetsAt: end.toISOString(),
        ...allowance(c, ledger),
        outboundAttempts: groups
            .filter((g) => g.outcome !== "reserved")
            .reduce((n, g) => n + g._count, 0),
        charged: ledger?.charged ?? 0,
        reportedHits: ledger?.reportedHits ?? null,
        reportedLimit: ledger?.reportedLimit ?? null,
        credits: ledger?.credits ?? null,
        attempts: groups.map((g) => ({
            endpoint: g.endpoint,
            scope: g.scope,
            outcome: g.outcome,
            count: g._count,
            cost: g._sum.cost ?? 0,
        })),
    };
}
export function ended(m: z.infer<typeof match>) {
    return (
        m.matchEnded === true ||
        Boolean(m.matchWinner) ||
        /\b(won by|abandoned|cancelled|no result|match tied|match drawn)\b/i.test(
            m.status,
        )
    );
}
function stableHash(input: unknown) {
    const canonical = JSON.stringify(input, (_, v) =>
        v && typeof v === "object" && !Array.isArray(v)
            ? Object.fromEntries(
                  Object.keys(v)
                      .sort()
                      .map((k) => [k, v[k]]),
              )
            : v,
    );
    return createHash("sha256").update(canonical).digest("hex");
}
async function save(
    tx: Prisma.TransactionClient,
    c: Config,
    job: Command,
    data: unknown,
    now: Date,
) {
    async function summary(raw: unknown) {
        const m = match.parse(raw);

        const existing = await tx.cricketMatch.findUnique({
            where: { id: m.id },
        });
        if (!c.ids.includes(m.id) && !existing?.dashboardSelected) return;
        if (existing?.finalHash && job.endpoint !== "match_scorecard") return;
        const merged = match.parse({ ...(existing?.summary as object), ...m });
        const relation = await linkSeries(tx, merged);
        await tx.cricketMatch.upsert({
            where: { id: m.id },
            create: { ...relation, id: m.id, summary: merged, updatedAt: now },
            update: { ...relation, summary: merged, updatedAt: now },
        });
    }
    if (job.endpoint === "series") {
        for (const entry of schemas.series.parse(data))
            await tx.cricketCatalogSeries.upsert({
                where: { id: entry.id },
                create: entry,
                update: { name: entry.name },
            });
    } else if (job.endpoint === "series_info") {
        const entry = schemas.series_info.parse(data);
        await tx.cricketCatalogSeries.update({
            where: { id: job.id },
            data: {
                name: entry.info.name,
                fixtures: entry.matchList,
                refreshedAt: now,
            },
        });
    } else if (
        job.endpoint === "matches" ||
        job.endpoint === "currentMatches"
    ) {
        const fixtures = schemas[job.endpoint].parse(data);
        const key = jobKey(job);
        await tx.cricketCatalogPage.upsert({
            where: { key },
            create: { key, fixtures, fetchedAt: now },
            update: { fixtures, fetchedAt: now },
        });
        for (const m of fixtures) await summary(m);
    } else if (job.endpoint === "match_info") await summary(data);
    else if (job.endpoint === "match_squad") {
        const teams = squad.parse(data);
        // Upcoming fixtures may have no announced players. Preserve an existing roster.
        if (!teams.some((team) => team.players.length)) {
            await tx.cricketMatch.updateMany({
                where: { id: job.id, squadAt: null },
                data: { squadAt: now },
            });
            return;
        }
        const reportedTeams = teams
            .filter((team) => team.players.length)
            .map((team) => team.teamName);
        await tx.cricketMember.deleteMany({
            where: {
                matchId: job.id,
                ...(reportedTeams.length < 2
                    ? { team: { in: reportedTeams } }
                    : {}),
            },
        });
        for (const team of teams)
            for (const p of team.players) {
                await tx.cricketPlayer.upsert({
                    where: { id: p.id },
                    create: { id: p.id, profile: p },
                    update: { profile: p },
                });
                await tx.cricketMember.upsert({
                    where: {
                        matchId_playerId: { matchId: job.id, playerId: p.id },
                    },
                    create: {
                        matchId: job.id,
                        playerId: p.id,
                        team: team.teamName,
                    },
                    update: { team: team.teamName },
                });
            }
        await tx.cricketMatch.update({
            where: { id: job.id },
            data: { squadAt: now },
        });
    } else if (job.endpoint === "match_scorecard") {
        const card = scorecard.parse(data);
        if (
            ended(card) &&
            !card.scorecard.length &&
            !/abandoned|cancelled|no result/i.test(card.status)
        )
            throw new ProviderError("invalid");
        const previous = await tx.cricketMatch.findUnique({
            where: { id: job.id },
        });
        const hash = ended(card) ? stableHash(card) : null;
        const finalized = Boolean(
            hash &&
            hash === previous?.finalHash &&
            previous.scoreAt &&
            +now - +previous.scoreAt >= c.reconcileMs,
        );
        await summary(card);
        await tx.cricketMatch.update({
            where: { id: job.id },
            data: {
                scorecard: card as Prisma.InputJsonValue,
                scoreAt: now,
                finalHash: hash,
                finalized,
            },
        });
    }
}

// Reserve before transport. Unknown outcomes after crashes remain charged.
export class CricketWorker {
    constructor(
        private db: PrismaClient,
        private c: Config,
        private provider: CricApi,
        private acquire = acquireLease,
        private clock = () => new Date(),
    ) {}
    async run(job: Command, automatic = false) {
        const { c } = this;
        if (
            !(await dailyBudget(this.db, c, this.clock())) ||
            !(await selected(this.db, c, job))
        )
            return;
        const release = await this.acquire(jobKey(job));
        if (!release) return;
        try {
            return await this.dispatch(job, automatic);
        } finally {
            await release();
        }
    }
    private async dispatch(job: Command, automatic: boolean) {
        const { db, c } = this;
        const key = jobKey(job),
            now = this.clock(),
            { day, end } = budgetWindow(now, c.resetMinute),
            cost = c.costs[job.endpoint];
        const scope = "id" in job ? job.id : String(job.offset);
        const token = randomUUID();
        const claim = await db.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(491726134)`;
            if ("id" in job && job.endpoint !== "series_info") {
                const row = await tx.cricketMatch.findUnique({
                    where: { id: job.id },
                    select: {
                        publication: true,
                        series: { select: { status: true } },
                    },
                });
                if (
                    row?.publication === "ARCHIVED" ||
                    (automatic &&
                        row &&
                        (row.publication !== "ACTIVE" ||
                            row.series?.status !== "ACTIVE"))
                )
                    return;
            }
            const existing = await tx.cricketJob.findUnique({ where: { key } });
            if (existing && existing.due > now) return;
            if (
                job.endpoint === "match_squad" &&
                !(await tx.cricketMatch.findUnique({
                    where: { id: job.id },
                    select: { id: true },
                }))
            )
                return;
            // Serialize upstream accounting, including unrelated endpoints and processes.
            if (
                await tx.cricketJob.count({
                    where: { token: { not: null }, due: { gt: now } },
                })
            )
                return;
            if (
                await tx.cricketDay.count({
                    where: { blockedUntil: { gt: now } },
                })
            )
                return;
            const usage = await tx.cricketDay.upsert({
                where: { day },
                create: { day },
                update: {},
            });
            const budget = effectiveBudget(c, usage.adminBudget);
            if (
                usage.exhausted ||
                Math.max(usage.charged, usage.estimatedHits) + cost >
                    Math.min(budget, usage.reportedLimit ?? budget)
            )
                return;
            // Avoid dispatch across a quota reset during the 10-second transport timeout.
            if (+end - +now < 15000) return;
            const due = new Date(+now + 60000);
            await tx.cricketJob.upsert({
                where: { key },
                create: { key, token, due },
                update: { token, due },
            });
            await tx.cricketDay.update({
                where: { day },
                data: {
                    charged: { increment: cost },
                    estimatedHits: { increment: cost },
                },
            });
            return tx.cricketAttempt.create({
                data: {
                    day,
                    endpoint: job.endpoint,
                    scope,
                    cost,
                    outcome: "reserved",
                },
            });
        });
        if (!claim) return;
        let quota: Quota = {},
            payload: unknown,
            failure: ProviderError | undefined;
        // If this write fails we have only a reservation. Do not dispatch.
        await db.cricketAttempt.update({
            where: { id: claim.id },
            data: { outcome: "dispatched" },
        });
        try {
            const reply =
                job.endpoint === "match_points"
                    ? await this.provider.matchPoints(scope, job.ruleset)
                    : await this.provider.request(job.endpoint, scope);
            quota = reply.quota;
            payload = reply.data;
        } catch (e) {
            failure =
                e instanceof ProviderError ? e : new ProviderError("transient");
            quota = failure.quota;
        }
        const finish = async (error?: ProviderError) =>
            db.$transaction(async (tx) => {
                await tx.$executeRaw`SELECT pg_advisory_xact_lock(491726134)`;
                const current = await tx.cricketJob.findUniqueOrThrow({
                    where: { key },
                });
                await tx.cricketAttempt.update({
                    where: { id: claim.id },
                    data: { outcome: error?.kind ?? "success" },
                });
                const ledger = await tx.cricketDay.findUniqueOrThrow({
                    where: { day },
                });
                await tx.cricketDay.update({
                    where: { day },
                    data: {
                        estimatedHits: Math.max(
                            ledger.estimatedHits,
                            quota.hitsToday ?? 0,
                        ),
                        reportedHits:
                            quota.hitsToday === undefined
                                ? undefined
                                : Math.max(
                                      ledger.reportedHits ?? 0,
                                      quota.hitsToday,
                                  ),
                        reportedLimit: quota.hitsLimit,
                        credits: quota.credits,
                        blockedUntil: error?.retryMs
                            ? new Date(+this.clock() + error.retryMs)
                            : undefined,
                        exhausted:
                            error?.kind === "quota" || error?.kind === "denied"
                                ? true
                                : undefined,
                    },
                });
                if (current.token !== token) return;
                const finished = this.clock();
                if (!error) await save(tx, c, job, payload, finished);
                const failures = error ? current.failures + 1 : 0;
                const delay = error
                    ? Math.max(
                          error.retryMs,
                          Math.min(
                              86400000,
                              c.intervals[job.endpoint] *
                                  2 ** Math.min(failures - 1, 10),
                          ),
                      )
                    : c.intervals[job.endpoint];
                const next =
                    error?.kind === "quota"
                        ? Math.max(+end, +finished + delay)
                        : +finished + delay;
                await tx.cricketJob.update({
                    where: { key },
                    data: {
                        token: null,
                        requested: error ? current.requested : false,
                        failures,
                        due: new Date(next),
                        ...(!error && job.endpoint === "match_points"
                            ? {
                                  points: schemas.match_points.parse(payload),
                                  pointsAt: finished,
                              }
                            : {}),
                    },
                });
            });
        try {
            await finish(failure);
        } catch {
            await finish(new ProviderError("invalid", quota));
            return;
        }
        if (!failure) return payload;
    }
    async tick(pendingOnly = false) {
        if (!(await dailyBudget(this.db, this.c, this.clock()))) return;
        const pending = await this.db.cricketJob.findMany({
            where: { requested: true, due: { lte: this.clock() } },
            orderBy: { due: "asc" },
        });
        const jobs = new Map<string, Command>();
        const add = (job: Command) => jobs.set(jobKey(job), job);
        for (const row of pending) add(fromKey(row.key));
        if (pendingOnly) {
            for (const job of jobs.values()) await this.run(job);
            return;
        }
        const followed = await this.db.cricketMatch.findMany({
            where: {
                publication: "ACTIVE",
                follow: true,
                dashboardSelected: true,
                series: { status: "ACTIVE" },
            },
            select: { id: true },
        });
        for (const id of new Set([
            ...this.c.ids,
            ...followed.map((m) => m.id),
        ])) {
            const row = await this.db.cricketMatch.findUnique({
                where: { id },
            });
            if (row?.finalized) continue;
            if (!row) {
                add({ endpoint: "match_info", id });
                continue;
            }
            const m = match.parse(row.summary);
            const start = m.dateTimeGMT
                ? Date.parse(
                      /(?:Z|[+-]\d\d:\d\d)$/i.test(m.dateTimeGMT)
                          ? m.dateTimeGMT
                          : m.dateTimeGMT + "Z",
                  )
                : NaN;
            const now = +this.clock();
            if (
                m.fantasyEnabled &&
                !ended(m) &&
                (!row.squadAt ||
                    (+row.squadAt < start - 3600000 && now >= start - 3600000))
            )
                add({ endpoint: "match_squad", id });
            if (
                m.fantasyEnabled &&
                (m.matchStarted || ended(m) || now >= start)
            ) {
                if (
                    !row.finalHash ||
                    !row.scoreAt ||
                    now - +row.scoreAt >= this.c.reconcileMs
                )
                    add({ endpoint: "match_scorecard", id });
            } else if (!ended(m)) add({ endpoint: "match_info", id });
        }
        const manual = new Set(pending.map((row) => row.key));
        for (const job of jobs.values())
            await this.run(job, !manual.has(jobKey(job)));
    }
}
async function acquireLease(key: string) {
    const redis = await connected(),
        token = randomUUID(),
        lock = "fantasyplay:cricket:lock:" + key;
    if (!(await redis.set(lock, token, { NX: true, PX: 60000 }))) return null;
    return async () => {
        await redis
            .eval(
                "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end return 0",
                { keys: [lock], arguments: [token] },
            )
            .catch(() => {});
    };
}
