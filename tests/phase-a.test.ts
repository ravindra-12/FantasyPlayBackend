import "dotenv/config";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";
import { AddressInfo } from "node:net";
import SwaggerParser from "@apidevtools/swagger-parser";
import { createApp } from "../src/http";
import { Identity } from "../src/auth/auth.service";

test("Phase A migrations and HTTP contract against isolated PostgreSQL schema", async (t) => {
    const source = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
    assert.ok(source, "Set TEST_DATABASE_URL for PostgreSQL integration tests");
    const url = new URL(source);
    if (!process.env.TEST_DATABASE_URL)
        assert.ok(
            ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname),
            "Set TEST_DATABASE_URL explicitly for a remote test database",
        );
    const namespace = "test_phase_a_" + randomUUID().replaceAll("-", "");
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
    const cli = "node_modules/prisma/build/index.js";
    execFileSync(process.execPath, [cli, "migrate", "deploy"], {
        env: { ...process.env, DATABASE_URL: url.href },
        stdio: "pipe",
    });
    execFileSync(
        process.execPath,
        [
            cli,
            "migrate",
            "diff",
            "--from-schema-datasource",
            "prisma/schema.prisma",
            "--to-schema-datamodel",
            "prisma/schema.prisma",
            "--exit-code",
        ],
        { env: { ...process.env, DATABASE_URL: url.href }, stdio: "pipe" },
    );
    process.env.JWT_SECRET = randomUUID() + randomUUID();
    process.env.NODE_ENV = "test";
    let code = "",
        now = Date.now(),
        ready = true;
    const api = createApp(new Identity(db, undefined, () => now), {
        async rateLimit() {},
        async redisReady() {
            if (!ready) throw Error();
        },
    });
    const server = api.listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    t.after(
        () => new Promise<void>((resolve) => server.close(() => resolve())),
    );
    const root = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    async function call(
        path: string,
        method = "GET",
        body?: object,
        access?: string,
    ) {
        const r = await fetch(root + "/api/v1" + path, {
            method,
            headers: {
                "content-type": "application/json",
                ...(access ? { authorization: "Bearer " + access } : {}),
            },
            body: JSON.stringify(body),
        });
        return { status: r.status, ...((await r.json()) as any) };
    }
    await t.test("health, readiness and published contract", async () => {
        assert.equal((await fetch(root + "/health")).status, 200);
        assert.equal((await fetch(root + "/ready")).status, 200);
        ready = false;
        assert.equal((await fetch(root + "/ready")).status, 503);
        ready = true;
        assert.equal((await fetch(root + "/api-docs/")).status, 200);
        const doc = await (await fetch(root + "/api-docs.json")).json();
        await SwaggerParser.validate(doc as any);
    });

    await t.test(
        "dashboard bootstrap, roles, sign-in, refresh replay, lockout and logout",
        async () => {
            process.env.ADMIN_BOOTSTRAP_TOKEN = randomUUID();
            process.env.ADMIN_JWT_SECRET = randomUUID() + randomUUID();
            const root = "/admin/auth/",
                owner = {
                    name: "Operator",
                    email: "Owner@example.test",
                    password: randomUUID(),
                };
            const create = (body: object, token?: string) =>
                call(root + "register", "POST", body, token);
            const login = (email: string, password: string) =>
                call(root + "login", "POST", { email, password });
            assert.equal((await create(owner)).status, 401);
            const results = await Promise.all([
                create(owner, process.env.ADMIN_BOOTSTRAP_TOKEN),
                create(owner, process.env.ADMIN_BOOTSTRAP_TOKEN),
            ]);
            assert.deepEqual(results.map((x) => x.status).sort(), [201, 403]);
            const signed = await login(owner.email, owner.password);
            assert.equal(signed.status, 200);
            const { accessToken, refreshToken, admin } = signed.data;
            assert.equal(admin.role, "SUPER_ADMIN");
            assert.equal(admin.email, owner.email.toLowerCase());
            assert.equal(
                (await call(root + "me", "GET", undefined, accessToken)).data
                    .admin.id,
                admin.id,
            );
            assert.equal(
                (await call("/auth/me", "GET", undefined, accessToken)).status,
                401,
            );
            const staff = { ...owner, email: "staff@example.test" };
            assert.equal(
                (await create(staff, accessToken)).data.admin.role,
                "ADMIN",
            );
            assert.equal((await create(staff, accessToken)).status, 409);
            const user = (await login(staff.email, staff.password)).data;
            assert.equal(
                (
                    await create(
                        {
                            ...staff,
                            email: "another@example.test",
                            role: "SUPER_ADMIN",
                        },
                        user.accessToken,
                    )
                ).status,
                403,
            );
            assert.equal(
                (
                    await call(
                        "/admin/cricket/usage",
                        "GET",
                        undefined,
                        user.accessToken,
                    )
                ).status,
                200,
            );
            assert.equal(
                (await call(root + "logout", "POST", {}, user.accessToken))
                    .status,
                200,
            );
            assert.equal(
                (await call(root + "me", "GET", undefined, user.accessToken))
                    .status,
                401,
            );
            assert.equal(
                (
                    await call(root + "refresh", "POST", {
                        refreshToken: user.refreshToken,
                    })
                ).status,
                401,
            );
            const rotated = await call(root + "refresh", "POST", {
                refreshToken,
            });
            assert.equal(rotated.status, 200);
            assert.equal(
                (await call(root + "refresh", "POST", { refreshToken })).status,
                401,
            );
            assert.equal(
                (
                    await call(
                        root + "me",
                        "GET",
                        undefined,
                        rotated.data.accessToken,
                    )
                ).status,
                401,
            );
            for (let i = 0; i < 5; i++)
                assert.equal(
                    (await login(staff.email, "incorrect")).status,
                    401,
                );
            assert.equal(
                (await login(staff.email, staff.password)).status,
                429,
            );
        },
    );
    const phone = "+12025550123";
    async function send(path = "/auth/send-otp") {
        now += 61000;
        const response = await call(path, "POST", { phone });
        assert.equal(response.status, 202);
        code = response.data.otp;
        assert.match(code, /^\d{6}$/);
    }
    async function verify() {
        return call("/auth/verify-otp", "POST", { phone, code });
    }
    await t.test("validation, cooldown, attempts and expiry", async () => {
        assert.equal(
            (await call("/auth/send-otp", "POST", { phone: "invalid" })).status,
            400,
        );
        await send();
        assert.equal(
            (await call("/auth/resend-otp", "POST", { phone })).status,
            429,
        );
        for (let i = 0; i < 5; i++)
            assert.equal(
                (
                    await call("/auth/verify-otp", "POST", {
                        phone,
                        code: code === "000000" ? "111111" : "000000",
                    })
                ).status,
                401,
            );
        assert.equal((await verify()).status, 401);
        await send("/auth/resend-otp");
        now += 300000;
        assert.equal((await verify()).status, 401);
    });
    await t.test(
        "profile, preferences, avatar validation, rotation and replay",
        async () => {
            await send();
            const login = await verify();
            assert.equal(login.status, 200);
            const { accessToken, refreshToken } = login.data;
            assert.equal((await verify()).status, 401);
            assert.equal(
                (
                    await call(
                        "/users/profile",
                        "PATCH",
                        { name: "Sam" },
                        accessToken,
                    )
                ).data.name,
                "Sam",
            );
            assert.equal(
                (
                    await call(
                        "/users/profile",
                        "PATCH",
                        { status: "ACTIVE" },
                        accessToken,
                    )
                ).status,
                400,
            );
            assert.equal(
                (
                    await call(
                        "/users/settings",
                        "PATCH",
                        { notificationsEnabled: false },
                        accessToken,
                    )
                ).data.notificationsEnabled,
                false,
            );
            assert.equal(
                (await call("/users/settings", "GET", undefined, accessToken))
                    .data.notificationsEnabled,
                false,
            );
            assert.equal(
                (await call("/users/avatar", "POST", {}, accessToken)).status,
                400,
            );
            assert.equal(
                (
                    await call(
                        "/users/match-history?limit=101",
                        "GET",
                        undefined,
                        accessToken,
                    )
                ).status,
                400,
            );
            assert.equal(
                (await call("/users/stats", "GET", undefined, accessToken)).data
                    .matchesPlayed,
                0,
            );
            const rotated = await call("/auth/refresh", "POST", {
                refreshToken,
            });
            assert.equal(rotated.status, 200);
            assert.equal(
                (await call("/auth/refresh", "POST", { refreshToken })).status,
                401,
            );
            assert.equal(
                (
                    await call(
                        "/auth/me",
                        "GET",
                        undefined,
                        rotated.data.accessToken,
                    )
                ).status,
                401,
            );
        },
    );
    await t.test(
        "logout, logout-all, blocked users and account deletion",
        async () => {
            now += 3600000;
            for (const action of ["logout", "logout-all"]) {
                await send();
                const { accessToken } = (await verify()).data;
                assert.equal(
                    (
                        await call(
                            "/auth/" + action,
                            "POST",
                            undefined,
                            accessToken,
                        )
                    ).status,
                    200,
                );
                assert.equal(
                    (
                        await call(
                            "/users/profile",
                            "GET",
                            undefined,
                            accessToken,
                        )
                    ).status,
                    401,
                );
            }
            await db.user.update({
                where: { phone },
                data: { status: "BLOCKED" },
            });
            await send();
            assert.equal((await verify()).status, 401);
            await db.user.update({
                where: { phone },
                data: { status: "ACTIVE" },
            });
            await send();
            const login = await verify();
            assert.equal(
                (
                    await call(
                        "/users/account",
                        "DELETE",
                        undefined,
                        login.data.accessToken,
                    )
                ).status,
                202,
            );
            assert.equal(
                (
                    await call(
                        "/auth/me",
                        "GET",
                        undefined,
                        login.data.accessToken,
                    )
                ).status,
                401,
            );
            await send();
            assert.equal((await verify()).status, 401);
            assert.equal(await db.userStatusHistory.count(), 1);
        },
    );
});
