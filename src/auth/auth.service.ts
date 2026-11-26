import {
    createHash,
    createHmac,
    randomBytes,
    randomInt,
    timingSafeEqual,
} from "node:crypto";
import jwt from "jsonwebtoken";
import { Prisma, PrismaClient } from "@prisma/client";

import { ApiError } from "../shared/api-error.js";
import { publicFields } from "../user/user.service.js";

/* -------------------------------------------------------------------------- */
/*                                   Errors                                   */
/* -------------------------------------------------------------------------- */

const denied = () =>
    new ApiError(401, "UNAUTHORIZED", "Credentials are invalid or expired");

const limited = () => new ApiError(429, "RATE_LIMITED", "Try again later");

const unavailable = () =>
    new ApiError(
        503,
        "SERVICE_UNAVAILABLE",
        "Authentication service unavailable",
    );

/* -------------------------------------------------------------------------- */
/*                                   Helpers                                  */
/* -------------------------------------------------------------------------- */

const hash = (value: string) =>
    createHash("sha256").update(value).digest("hex");

export async function sendSms(phone: string, code: string) {
    const { MSG91_AUTH_KEY, MSG91_TEMPLATE_ID } = process.env;

    if (!MSG91_AUTH_KEY || !MSG91_TEMPLATE_ID) throw unavailable();

    try {
        const r = await fetch("https://control.msg91.com/api/v5/flow", {
            method: "POST",
            signal: AbortSignal.timeout(5000),
            headers: {
                authkey: MSG91_AUTH_KEY,
                "content-type": "application/json",
            },
            body: JSON.stringify({
                template_id: MSG91_TEMPLATE_ID,
                recipients: [{ mobiles: phone.slice(1), VAR1: code }],
            }),
        });

        if (!r.ok || ((await r.json()) as { type?: string }).type !== "success")
            throw unavailable();
    } catch {
        throw unavailable();
    }
}

/* -------------------------------------------------------------------------- */
/*                                  Identity                                  */
/* -------------------------------------------------------------------------- */

export class Identity {
    constructor(
        readonly db: PrismaClient,
        private send = sendSms,
        private clock = () => Date.now(),
    ) {}

    /* ------------------------------- Logout -------------------------------- */

    async logout(session: { id: string; userId: string }, all: boolean) {
        await this.db.userSession.updateMany({
            where: all ? { userId: session.userId } : { id: session.id },
            data: { revoked: true },
        });
    }

    /* ----------------------------- Private utils --------------------------- */

    private secret() {
        const key = process.env.JWT_SECRET;

        if (!key || Buffer.byteLength(key) < 32) throw unavailable();

        return key;
    }

    private digest(phone: string, code: string, time: Date) {
        return createHmac("sha256", this.secret())
            .update([phone, code, time.toISOString()].join(":"))
            .digest("hex");
    }

    private async issue(
        tx: Prisma.TransactionClient,
        id: string,
        sessionId: string,
    ) {
        const refreshToken = randomBytes(48).toString("base64url");

        await tx.refreshToken.create({
            data: {
                digest: hash(refreshToken),
                sessionId,
                expiresAt: new Date(this.clock() + 30 * 86400000),
            },
        });

        const accessToken = jwt.sign(
            { sid: sessionId, iat: Math.floor(this.clock() / 1000) },
            this.secret(),
            {
                algorithm: "HS256",
                subject: id,
                audience: "fantasyplay-user",
                expiresIn: 900,
            },
        );

        return { accessToken, refreshToken, expiresIn: 900 };
    }

    /* ------------------------------ Challenge ------------------------------ */

    async challenge(phone: string) {
        const now = new Date(this.clock());
        const code = randomInt(0, 1000000).toString().padStart(6, "0");
        const digest = this.digest(phone, code, now);

        await this.db.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${phone}))`;

            const old = await tx.otpVerification.findUnique({
                where: { phone },
            });

            const inWindow =
                old && now.getTime() - old.windowStart.getTime() < 3600000;

            if (
                old &&
                (now.getTime() - old.sentAt.getTime() < 60000 ||
                    (inWindow && old.sends >= 5))
            )
                throw limited();

            const data = {
                digest,
                sentAt: now,
                expiresAt: new Date(+now + 300000),
                attempts: 0,
                windowStart: inWindow ? old.windowStart : now,
                sends: inWindow ? old.sends + 1 : 1,
            };

            await tx.otpVerification.upsert({
                where: { phone },
                create: { phone, ...data },
                update: data,
            });
        });

        if (["development", "test"].includes(process.env.NODE_ENV ?? ""))
            return { otp: code };

        try {
            await this.send(phone, code);
        } catch {
            await this.db.otpVerification.updateMany({
                where: { phone, digest },
                data: { attempts: 5 },
            });

            throw unavailable();
        }
    }

    /* -------------------------------- Verify ------------------------------- */

    async verify(phone: string, code: string) {
        const result = await this.db.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${phone}))`;

            const otp = await tx.otpVerification.findUnique({
                where: { phone },
            });

            if (!otp || +otp.expiresAt <= this.clock() || otp.attempts >= 5)
                return null;

            const valid = timingSafeEqual(
                Buffer.from(otp.digest),
                Buffer.from(this.digest(phone, code, otp.sentAt)),
            );

            await tx.otpVerification.update({
                where: { phone },
                data: { attempts: valid ? 5 : otp.attempts + 1 },
            });

            if (!valid) return null;

            const user = await tx.user.upsert({
                where: { phone },
                create: { phone },
                update: {},
                select: { ...publicFields, status: true },
            });

            if (user.status !== "ACTIVE") return null;

            const session = await tx.userSession.create({
                data: { userId: user.id },
            });

            const { status, ...profile } = user;

            return {
                user: profile,
                ...(await this.issue(tx, user.id, session.id)),
            };
        });

        if (!result) throw denied();

        return result;
    }

    /* -------------------------------- Rotate ------------------------------- */

    async rotate(token: string) {
        const digest = hash(token);

        const result = await this.db.$transaction(async (tx) => {
            const row = await tx.refreshToken.findUnique({
                where: { digest },
                include: {
                    session: {
                        include: { user: { select: { status: true } } },
                    },
                },
            });

            if (
                !row ||
                row.session.revoked ||
                row.session.user.status !== "ACTIVE" ||
                +row.expiresAt <= this.clock()
            )
                return null;

            const claimed = await tx.refreshToken.updateMany({
                where: { digest, used: false },
                data: { used: true },
            });

            if (!claimed.count) {
                await tx.userSession.update({
                    where: { id: row.sessionId },
                    data: { revoked: true },
                });

                return null;
            }

            return this.issue(tx, row.session.userId, row.sessionId);
        });

        if (!result) throw denied();

        return result;
    }

    /* ----------------------------- Authenticate ---------------------------- */

    async authenticate(header?: string) {
        const key = this.secret();
        let body;

        try {
            body = jwt.verify(
                /^Bearer ([^ ]+)$/i.exec(header ?? "")?.[1] ?? "",
                key,
                {
                    algorithms: ["HS256"],
                    audience: "fantasyplay-user",
                    clockTimestamp: Math.floor(this.clock() / 1000),
                },
            );
        } catch {
            throw denied();
        }

        if (
            typeof body === "string" ||
            typeof body.sid !== "string" ||
            typeof body.sub !== "string"
        )
            throw denied();

        const session = await this.db.userSession.findFirst({
            where: {
                id: body.sid,
                userId: body.sub,
                revoked: false,
                user: { status: "ACTIVE" },
            },
            select: { id: true, userId: true },
        });

        if (!session) throw denied();

        return session;
    }
}
