import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { PrismaClient } from "@prisma/client";
import SwaggerParser from "@apidevtools/swagger-parser";
import { createApp } from "../src/http";
import { Identity } from "../src/auth/auth.service";

test("HTTP validation, private routes and Swagger work without external services", async (t) => {
    process.env.JWT_SECRET = "synthetic-local-unit-test-secret-only";
    const db = new PrismaClient();
    const app = createApp(new Identity(db), {
        async rateLimit() {},
        async redisReady() {},
    });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(async () => {
        server.close();
        await db.$disconnect();
    });
    const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
    const doc = (await (await fetch(base + "/api-docs.json")).json()) as any;
    await SwaggerParser.validate(doc);
    assert.equal((await fetch(base + "/api-docs/")).status, 200);
    assert.equal((await fetch(base + "/health")).status, 200);
    for (const [path, verbs] of Object.entries(doc.paths)) {
        for (const [method, op] of Object.entries(
            verbs as Record<string, any>,
        )) {
            if (op.security?.length) {
                const response = await fetch(base + path, {
                    method: method.toUpperCase(),
                });
                assert.equal(response.status, 401, path);
                const body = (await response.json()) as any;
                assert.equal(
                    body.requestId,
                    response.headers.get("x-request-id"),
                );
            }
        }
    }
    for (const input of [
        { phone: "bad" },
        { phone: "+12025550123", role: "admin" },
    ]) {
        const r = await fetch(base + "/api/v1/auth/send-otp", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(input),
        });
        assert.equal(r.status, 400);
    }
});
