import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { ApiError } from "../src/shared/api-error";
import { execFileSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";
import { CricApi, ProviderError, type Endpoint } from "../src/cricket/provider";
import { cricketConfig, budgetWindow } from "../src/cricket/config";
import { CricketWorker, enqueue, usage } from "../src/cricket/sync";
import { CricketReads } from "../src/cricket/reads";
import { createApp } from "../src/http";
import { Identity } from "../src/auth/auth.service";
import type { AddressInfo } from "node:net";

const id = randomUUID(),
    other = randomUUID(),
    playerId = randomUUID();
const basic = {
    id,
    name: "India v Test Visitors",
    status: "Live",
    teams: ["India", "Test Visitors"],
    series_id: id,
    fantasyEnabled: true,
    matchStarted: true,
};
const player = { id: playerId, name: "Fixture Player", role: "Bowler" };
const evaluation = {
    innings: [
        {
            inning: "First",
            batting: [],
            bowling: [{ ...player, points: -2 }],
            catching: [],
        },
    ],
    totals: [{ ...player, points: -2 }],
};
const fixtures: Record<Endpoint, unknown> = {
    series: [{ id, name: "Test Series" }],
    series_info: { info: { id, name: "Test Series" }, matchList: [basic] },
    matches: [basic, { ...basic, id: other }],
    currentMatches: [basic],
    match_info: basic,
    match_squad: [{ teamName: "India", players: [player] }],
    match_scorecard: {
        ...basic,
        scorecard: [
            { inning: "First", batting: [], bowling: [], totals: { R: 150 } },
        ],
    },
    match_points: evaluation,
};
const fakeKey = "fixture-credential-only";
test("temporary request throttling preserves the provider retry interval", async () => {
    const api = new CricApi(fakeKey, async () =>
        Response.json(
            {
                status: "failure",
                reason: "Too many requests",
                info: { hitsToday: 4, hitsLimit: 90 },
            },
            { status: 429, headers: { "Retry-After": "120" } },
        ),
    );
    await assert.rejects(
        api.request("matches", "0"),
        (e) =>
            e instanceof ProviderError &&
            e.kind === "throttled" &&
            e.retryMs === 120000 &&
            e.quota.hitsToday === 4,
    );
});
test("documented CricAPI request shapes and safe validated outputs", async () => {
    for (const endpoint of Object.keys(fixtures) as Endpoint[]) {
        const list = ["series", "matches", "currentMatches"].includes(endpoint);
        const api = new CricApi(fakeKey, async (input) => {
            const u = new URL(String(input));
            assert.equal(u.pathname, "/v1/" + endpoint);
            assert.equal(u.searchParams.get("apikey"), fakeKey);
            assert.equal(
                u.searchParams.get(list ? "offset" : "id"),
                list ? "25" : id,
            );
            assert.equal(
                u.searchParams.get("ruleset"),
                endpoint === "match_points" ? "7" : null,
            );
            return Response.json({
                apikey: fakeKey,
                status: "success",
                data: fixtures[endpoint],
                info: { ruleset: 7, hitsToday: 2, hitsLimit: 30 },
            });
        });
        const reply =
            endpoint === "match_points"
                ? await api.matchPoints(id, 7)
                : await api.request(endpoint, list ? "25" : id);
        assert.ok(reply.data);
        assert.ok(!JSON.stringify(reply).includes(fakeKey));
    }
    for (const data of [
        { ...evaluation, totals: [{ ...player, points: "3" }] },
        { totals: [] },
        { ...evaluation, totals: [{ ...player, name: fakeKey, points: 1 }] },
    ]) {
        const api = new CricApi(fakeKey, async () =>
            Response.json({ status: "success", data }),
        );
        await assert.rejects(
            api.matchPoints(id, 0),
            (e) =>
                e instanceof ProviderError &&
                e.kind === "invalid" &&
                !e.message.includes(fakeKey),
        );
    }
    assert.notEqual(
        budgetWindow(new Date("2026-11-25T05:29:59Z"), 330).day,
        budgetWindow(new Date("2026-11-25T05:30:00Z"), 330).day,
    );
});
test("selected-match sync, concurrency, persistence, cache, quota and final reconciliation", async (t) => {
    const url = new URL(
        process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL!,
    );
    assert.ok(
        process.env.TEST_DATABASE_URL ||
            ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname),
    );
    const namespace = "test_cricket_" + randomUUID().replaceAll("-", "");
    url.searchParams.set("schema", namespace);
    const db = new PrismaClient({ datasourceUrl: url.href });
    await db.$executeRawUnsafe('CREATE SCHEMA "' + namespace + '"');
    t.after(async () => {
        try {
            await db.$executeRawUnsafe(
                'DROP SCHEMA "' + namespace + '" CASCADE',
            );
        } finally {
            await db.$disconnect();
        }
    });
    execFileSync(
        process.execPath,
        ["node_modules/prisma/build/index.js", "migrate", "deploy"],
        { env: { ...process.env, DATABASE_URL: url.href }, stdio: "pipe" },
    );
    const c = cricketConfig({
        CRICKET_MATCH_IDS: id,
        CRICKET_DAILY_BUDGET: "100",
        CRICKET_COST_MATCH_SCORECARD: "3",
    });
    let now = Date.parse("2026-11-25T12:00Z"),
        bad = false,
        terminal = false,
        runs = 150,
        limit = false;
    const calls: Endpoint[] = [];
    const api = new CricApi(fakeKey, async (input) => {
        const endpoint = new URL(String(input)).pathname
            .split("/")
            .pop() as Endpoint;
        calls.push(endpoint);
        if (limit)
            return Response.json({
                status: "failure",
                reason: "Daily hit limit exceeded",
                info: { hitsToday: 96, hitsLimit: 100 },
            });
        if (bad) return Response.json({ status: "failure" }, { status: 503 });
        const data =
            endpoint === "match_scorecard"
                ? {
                      ...basic,
                      status: terminal ? "India won by 1 run" : "Live",
                      matchEnded: terminal,
                      scorecard: [
                          {
                              inning: "First",
                              batting: [],
                              bowling: [],
                              totals: { R: runs },
                          },
                      ],
                  }
                : fixtures[endpoint];
        return Response.json({
            status: "success",
            data,
            info: { hitsToday: calls.length, hitsLimit: 100, credits: 9 },
        });
    });
    const lease = async () => async () => {};
    const worker = () =>
        new CricketWorker(db, c, api, lease, () => new Date(now));
    const tick = () => {
        now += 300001;
    };
    const list = { endpoint: "matches", offset: 0 } as const;
    await new CricketWorker(db, { ...c, budget: 0 }, api, lease).tick();
    await assert.rejects(enqueue(db, c, { endpoint: "match_info", id: other }));
    await Promise.all(Array.from({ length: 10 }, () => worker().run(list)));
    assert.deepEqual(calls, ["matches"]);
    assert.equal(await db.cricketMatch.count(), 1);
    await worker().run({ endpoint: "match_info", id: other });
    assert.equal(calls.length, 1);
    tick();
    await worker().run(list);
    assert.equal(await db.cricketMatch.count(), 1);
    const draftCalls = calls.length;
    await worker().tick();
    assert.equal(calls.length, draftCalls);
    await db.cricketCatalogSeries.update({
        where: { id },
        data: { status: "ACTIVE" },
    });
    await worker().tick();
    assert.equal(calls.length, draftCalls);
    await db.cricketMatch.update({
        where: { id },
        data: { publication: "ACTIVE" },
    });
    await worker().tick();
    assert.ok(!calls.includes("match_points"));
    assert.equal(await db.cricketPlayer.count(), 1);
    assert.equal(await db.cricketMember.count(), 1);
    const cache = new Map<string, string>();
    const read = new CricketReads(db, c, async () => ({
        get: async (k) => cache.get(k) ?? null,
        setEx: async (k, _, v) => cache.set(k, v),
    }));
    const before = calls.length;
    assert.equal((await read.read(id, "players")).value[0].player.id, playerId);
    await Promise.all(
        Array.from({ length: 100 }, () => read.read(id, "scorecard")),
    );
    assert.equal((await read.list()).length, 1);
    await db.cricketMatch.update({
        where: { id },
        data: { publication: "INACTIVE" },
    });
    assert.deepEqual(await read.list(), []);
    await assert.rejects(read.read(id, "scorecard"), { status: 404 });
    await db.cricketMatch.update({
        where: { id },
        data: { publication: "ACTIVE" },
    });
    await db.cricketCatalogSeries.update({
        where: { id },
        data: { status: "INACTIVE" },
    });
    assert.deepEqual(await read.list(), []);
    for (const part of ["summary", "players", "scorecard"] as const)
        await assert.rejects(read.read(id, part), { status: 404 });
    assert.ok((await read.read(id, "scorecard", false)).value);
    await db.cricketCatalogSeries.update({
        where: { id },
        data: { status: "ACTIVE" },
    });
    cache.clear();
    assert.ok((await read.read(id, "scorecard")).value);
    const offline = new CricketReads(db, c, async () => {
        throw Error("offline");
    });
    assert.ok((await offline.read(id, "scorecard")).value);
    assert.equal(calls.length, before);
    const score = { endpoint: "match_scorecard", id } as const;
    const prior = await db.cricketMatch.findUniqueOrThrow({ where: { id } });
    bad = true;
    tick();
    await worker().run(score);
    assert.deepEqual(
        (await db.cricketMatch.findUniqueOrThrow({ where: { id } })).scorecard,
        prior.scorecard,
    );
    bad = false;
    terminal = true;
    tick();
    await worker().run(score);
    runs++;
    tick();
    await worker().tick();
    assert.equal(
        (await db.cricketMatch.findUniqueOrThrow({ where: { id } })).finalized,
        false,
    );
    tick();
    await worker().tick();
    assert.equal(
        (await db.cricketMatch.findUniqueOrThrow({ where: { id } })).finalized,
        true,
    );
    const finished = calls.length;
    tick();
    await worker().tick();
    assert.equal(calls.length, finished);
    await enqueue(db, c, { endpoint: "match_points", id, ruleset: 0 });
    await worker().tick();
    assert.equal(calls.at(-1), "match_points");
    assert.ok(
        (
            await db.cricketJob.findFirstOrThrow({
                where: { key: { startsWith: "match_points:" } },
            })
        ).points,
    );
    const totals = await usage(db, c, new Date(now));
    assert.equal(
        totals.charged,
        calls.length + 2 * calls.filter((x) => x === "match_scorecard").length,
    );
    assert.equal(totals.reportedHits, calls.length);
    assert.equal(totals.outboundAttempts, calls.length);
    tick();
    await new CricketWorker(
        db,
        { ...c, budget: totals.charged + 1 },
        api,
        lease,
        () => new Date(now),
    ).run(score);
    assert.equal(calls.at(-1), "match_points");
    limit = true;
    await worker().run(list);
    const exhausted = calls.length;
    tick();
    await worker().run(score);
    assert.equal(calls.length, exhausted);
    assert.equal((await usage(db, c, new Date(now))).remaining, 0);
    now += 86400000;
    limit = false;
    await worker().run(score);
    assert.equal(calls.length, exhausted + 1);
    const discoveryConfig = { ...c, ids: [] };
    const discover = new CricketWorker(
        db,
        discoveryConfig,
        api,
        lease,
        () => new Date(now),
    );
    await enqueue(db, discoveryConfig, { endpoint: "series", offset: 0 });
    await discover.tick();
    assert.equal(
        (await db.cricketCatalogSeries.findUniqueOrThrow({ where: { id } }))
            .name,
        "Test Series",
    );
    await enqueue(db, discoveryConfig, { endpoint: "series_info", id });
    await discover.tick();
    assert.ok(
        Array.isArray(
            (await db.cricketCatalogSeries.findUniqueOrThrow({ where: { id } }))
                .fixtures,
        ),
    );
    await enqueue(db, discoveryConfig, {
        endpoint: "currentMatches",
        offset: 0,
    });
    await discover.tick();
    assert.equal(
        (
            await db.cricketCatalogPage.findUniqueOrThrow({
                where: { key: "currentMatches:0:0" },
            })
        ).fixtures[0].id,
        id,
    );
    assert.equal(
        (
            await db.cricketCatalogPage.findUniqueOrThrow({
                where: { key: "matches:0:0" },
            })
        ).fixtures.length,
        2,
    );
    // Read-only HTTP routes use the standard response envelope and cannot dispatch upstream.
    process.env.CRICKET_MATCH_IDS = id;
    const token = randomUUID();
    process.env.CRICKET_OPERATOR_TOKEN_SHA256 = createHash("sha256")
        .update(token)
        .digest("hex");
    let redisOffline = true;
    const app = createApp(
        new Identity(db),
        {
            async rateLimit() {
                if (redisOffline)
                    throw new ApiError(
                        503,
                        "SERVICE_UNAVAILABLE",
                        "Rate limiter unavailable",
                    );
            },
            async redisReady() {},
        },
        undefined,
        async () => {
            throw Error("cache unavailable");
        },
    );
    const server = app.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    t.after(() => new Promise<void>((r) => server.close(() => r())));
    const root =
        "http://127.0.0.1:" +
        (server.address() as AddressInfo).port +
        "/api/v1";
    for (const path of [
        "/matches",
        "/matches/" + id,
        "/matches/" + id + "/players",
        "/matches/" + id + "/scorecard",
    ]) {
        assert.equal((await fetch(root + path)).status, 200);
    }
    assert.equal((await fetch(root + "/matches/" + other)).status, 404);
    redisOffline = false;
    assert.equal(
        (
            await fetch(root + "/admin/cricket/usage", {
                headers: { Authorization: "Bearer " + token },
            })
        ).status,
        200,
    );
    assert.equal(
        (
            await fetch(root + "/admin/cricket/sync", {
                method: "POST",
                headers: {
                    Authorization: "Bearer " + token,
                    "content-type": "application/json",
                },
                body: JSON.stringify({ endpoint: "match_squad", id }),
            })
        ).status,
        202,
    );
    assert.equal(
        (
            await fetch(root + "/admin/cricket/usage", {
                headers: { Authorization: "Bearer test-user" },
            })
        ).status,
        403,
    );
});
