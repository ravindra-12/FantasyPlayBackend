import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import jwt from "jsonwebtoken";
import { type AdminRole, type PrismaClient, type Prisma } from "@prisma/client";
import { ApiError } from "../shared/api-error.js";
const derive = promisify(scrypt);
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const denied = () =>
    new ApiError(
        401,
        "UNAUTHORIZED",
        "Admin credentials are invalid or expired",
    );
const forbidden = () =>
    new ApiError(403, "FORBIDDEN", "Super admin authorization required");
const fields = { id: true, email: true, name: true, role: true } as const;
type Profile = Prisma.AdminAccountGetPayload<{ select: typeof fields }>;
const permissions = (role: AdminRole) =>
    role === "SUPER_ADMIN" ? ["admin.create", "match.write"] : ["match.write"];
const profile = (admin: Profile) => ({
    ...admin,
    permissions: permissions(admin.role),
});
const bearer = (header?: string) =>
    /^Bearer ([^ ]+)$/i.exec(header ?? "")?.[1] ?? "";
function secret() {
    const key = process.env.ADMIN_JWT_SECRET;
    if (!key || Buffer.byteLength(key) < 32 || key === process.env.JWT_SECRET)
        throw new ApiError(
            503,
            "SERVICE_UNAVAILABLE",
            "Admin signing key unavailable",
        );
    return key;
}
export class AdminAuth {
    constructor(private db: PrismaClient) {}
    async register(
        header: string | undefined,
        input: {
            email: string;
            name: string;
            password: string;
            role?: AdminRole;
        },
    ) {
        const bootstrap = process.env.ADMIN_BOOTSTRAP_TOKEN;
        const first =
            bootstrap &&
            bootstrap.length >= 32 &&
            timingSafeEqual(
                Buffer.from(digest(bearer(header))),
                Buffer.from(digest(bootstrap)),
            );
        if (!first && !header) throw denied();
        const actor = first ? null : await this.authenticate(header);
        if (actor && actor.admin.role !== "SUPER_ADMIN") throw forbidden();
        const salt = randomBytes(16).toString("hex");
        const passwordHash =
            salt +
            ":" +
            ((await derive(input.password, salt, 64)) as Buffer).toString(
                "hex",
            );
        return this.db.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(47612061)`;
            if (first && (await tx.adminAccount.count())) throw forbidden();
            if (first && input.role === "ADMIN")
                throw new ApiError(
                    400,
                    "VALIDATION_ERROR",
                    "First account must be a super admin",
                );
            if (
                await tx.adminAccount.findUnique({
                    where: { email: input.email },
                })
            )
                throw new ApiError(
                    409,
                    "EMAIL_EXISTS",
                    "Admin email already registered",
                );
            const admin = await tx.adminAccount.create({
                data: {
                    email: input.email,
                    name: input.name,
                    passwordHash,
                    role: first ? "SUPER_ADMIN" : (input.role ?? "ADMIN"),
                    createdById: actor?.admin.id,
                },
                select: fields,
            });
            return { admin: profile(admin) };
        });
    }
    private async issue(
        tx: Prisma.TransactionClient,
        session: { id: string; adminId: string },
    ) {
        const refreshToken = randomBytes(48).toString("base64url");
        await tx.adminRefreshToken.create({
            data: {
                digest: digest(refreshToken),
                sessionId: session.id,
                expiresAt: new Date(Date.now() + 30 * 86400000),
            },
        });
        const accessToken = jwt.sign({ sid: session.id }, secret(), {
            algorithm: "HS256",
            audience: "fantasyplay-admin",
            subject: session.adminId,
            expiresIn: 900,
        });
        return { accessToken, refreshToken, expiresIn: 900 };
    }
    async login(email: string, password: string) {
        const existing = await this.db.adminAccount.findUnique({
            where: { email },
        });
        const [salt, expected] = (
            existing?.passwordHash ?? "0:" + "00".repeat(64)
        ).split(":");
        const actual = (await derive(password, salt, 64)) as Buffer;
        if (!existing) throw denied();
        const valid = timingSafeEqual(actual, Buffer.from(expected, "hex"));
        const result = await this.db.$transaction(async (tx) => {
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${existing.id}))`;
            const admin = await tx.adminAccount.findUniqueOrThrow({
                where: { id: existing.id },
            });
            if (admin.lockedUntil && +admin.lockedUntil > Date.now())
                throw new ApiError(429, "RATE_LIMITED", "Try again later");
            if (!valid) {
                const failures = (admin.lockedUntil ? 0 : admin.failures) + 1;
                await tx.adminAccount.update({
                    where: { id: admin.id },
                    data: {
                        failures,
                        lockedUntil:
                            failures >= 5
                                ? new Date(Date.now() + 900000)
                                : null,
                    },
                });
                return null;
            }
            await tx.adminAccount.update({
                where: { id: admin.id },
                data: { failures: 0, lockedUntil: null },
            });
            const session = await tx.adminSession.create({
                data: { adminId: admin.id },
            });
            return {
                admin: profile({
                    id: admin.id,
                    email: admin.email,
                    name: admin.name,
                    role: admin.role,
                }),
                ...(await this.issue(tx, session)),
            };
        });
        if (!result) throw denied();
        return result;
    }
    async authenticate(header?: string) {
        const key = secret();
        let body;
        try {
            body = jwt.verify(bearer(header), key, {
                algorithms: ["HS256"],
                audience: "fantasyplay-admin",
            });
        } catch {
            throw denied();
        }
        if (
            typeof body === "string" ||
            typeof body.sid !== "string" ||
            typeof body.sub !== "string"
        )
            throw denied();
        const session = await this.db.adminSession.findFirst({
            where: { id: body.sid, adminId: body.sub, revoked: false },
            select: { id: true, admin: { select: fields } },
        });
        if (!session) throw denied();
        return { id: session.id, admin: profile(session.admin) };
    }
    async refresh(raw: string) {
        const hash = digest(raw);
        const result = await this.db.$transaction(async (tx) => {
            const row = await tx.adminRefreshToken.findUnique({
                where: { digest: hash },
                include: { session: true },
            });
            if (!row || row.session.revoked || +row.expiresAt <= Date.now())
                return null;
            const claimed = await tx.adminRefreshToken.updateMany({
                where: { digest: hash, used: false },
                data: { used: true },
            });
            if (!claimed.count) {
                await tx.adminSession.update({
                    where: { id: row.sessionId },
                    data: { revoked: true },
                });
                return null;
            }
            return this.issue(tx, row.session);
        });
        if (!result) throw denied();
        return result;
    }
    async logout(sessionId: string) {
        await this.db.adminSession.update({
            where: { id: sessionId },
            data: { revoked: true },
        });
    }
}
