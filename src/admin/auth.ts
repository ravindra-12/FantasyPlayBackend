import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import jwt from "jsonwebtoken";
import { type AdminRole, type PrismaClient, type Prisma } from "@prisma/client";
import { ApiError } from "../shared/api-error.js";

/* -------------------------------------------------------------------------- */
/*                               Helper utilities                             */
/* -------------------------------------------------------------------------- */

// Promisified scrypt, used for password hashing.
const derive = promisify(scrypt);

// SHA-256 hex digest. Used for hashing refresh tokens before storing them,
// and for comparing bearer tokens in constant time.
const digest = (s: string) => createHash("sha256").update(s).digest("hex");

// Generic 401 error. Same message for every auth failure so we never leak
// whether an email exists, a token is expired, a session is revoked, etc.
const denied = () =>
    new ApiError(
        401,
        "UNAUTHORIZED",
        "Admin credentials are invalid or expired",
    );

// 403 error for actions that need the SUPER_ADMIN role.
const forbidden = () =>
    new ApiError(403, "FORBIDDEN", "Super admin authorization required");

// Only these admin fields are ever selected / returned to callers
// (passwordHash and lockout data are never exposed).
const fields = { id: true, email: true, name: true, role: true } as const;
type Profile = Prisma.AdminAccountGetPayload<{ select: typeof fields }>;

// Maps a role to the list of permissions it grants.
const permissions = (role: AdminRole) =>
    role === "SUPER_ADMIN"
        ? ["admin.create", "match.write", "contest.write"]
        : ["match.write", "contest.write"];

// Public admin profile = safe fields + computed permissions.
const profile = (admin: Profile) => ({
    ...admin,
    permissions: permissions(admin.role),
});

// Extracts the token from an "Authorization: Bearer <token>" header.
// Returns an empty string if the header is missing or malformed.
const bearer = (header?: string) =>
    /^Bearer ([^ ]+)$/i.exec(header ?? "")?.[1] ?? "";

// Returns the admin JWT signing key, or throws 503 if it is unsafe:
//  - missing
//  - shorter than 32 bytes
//  - identical to the normal user JWT secret (admin and user tokens
//    must never be interchangeable)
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

/* -------------------------------------------------------------------------- */
/*                               Admin auth service                           */
/* -------------------------------------------------------------------------- */

export class AdminAuth {
    constructor(private db: PrismaClient) {}

    /**
     * Registers a new admin account.
     *
     * Two ways to call it:
     *  1. Bootstrap: the bearer token equals ADMIN_BOOTSTRAP_TOKEN. Allowed only
     *     while no admin exists, and always creates a SUPER_ADMIN.
     *  2. Normal: the caller is an authenticated SUPER_ADMIN.
     */
    async register(
        header: string | undefined,
        input: {
            email: string;
            name: string;
            password: string;
            role?: AdminRole;
        },
    ) {
        // Check whether the bearer token matches the bootstrap token.
        // Both sides are hashed first so timingSafeEqual gets equal-length
        // buffers and the comparison is constant-time.
        const bootstrap = process.env.ADMIN_BOOTSTRAP_TOKEN;
        const first =
            bootstrap &&
            bootstrap.length >= 32 &&
            timingSafeEqual(
                Buffer.from(digest(bearer(header))),
                Buffer.from(digest(bootstrap)),
            );

        // Not bootstrap and no auth header at all -> reject.
        if (!first && !header) throw denied();

        // Not bootstrap -> the caller must be a logged-in SUPER_ADMIN.
        const actor = first ? null : await this.authenticate(header);
        if (actor && actor.admin.role !== "SUPER_ADMIN") throw forbidden();

        // Hash the password: random 16-byte salt + 64-byte scrypt key.
        // Stored as "salt:hash".
        const salt = randomBytes(16).toString("hex");
        const passwordHash =
            salt +
            ":" +
            ((await derive(input.password, salt, 64)) as Buffer).toString(
                "hex",
            );

        return this.db.$transaction(async (tx) => {
            // Global advisory lock so two concurrent bootstrap calls
            // can't both create the first admin.
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(47612061)`;

            // Bootstrap is only valid when there are no admins yet.
            if (first && (await tx.adminAccount.count())) throw forbidden();

            // The first account must be a SUPER_ADMIN.
            if (first && input.role === "ADMIN")
                throw new ApiError(
                    400,
                    "VALIDATION_ERROR",
                    "First account must be a super admin",
                );

            // Email must be unique.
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

            // Create the account. Bootstrap -> SUPER_ADMIN, otherwise the
            // requested role (defaults to ADMIN). Records who created it.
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

    /**
     * Issues a fresh token pair for a session:
     *  - refresh token: random, stored only as a SHA-256 digest, valid 30 days
     *  - access token: short-lived JWT (15 minutes) bound to the session id
     */
    private async issue(
        tx: Prisma.TransactionClient,
        session: { id: string; adminId: string },
    ) {
        // Opaque refresh token (only its digest goes to the database).
        const refreshToken = randomBytes(48).toString("base64url");
        await tx.adminRefreshToken.create({
            data: {
                digest: digest(refreshToken),
                sessionId: session.id,
                expiresAt: new Date(Date.now() + 30 * 86400000), // 30 days
            },
        });

        // Access token: sub = admin id, sid = session id, expires in 900s.
        const accessToken = jwt.sign({ sid: session.id }, secret(), {
            algorithm: "HS256",
            audience: "fantasyplay-admin",
            subject: session.adminId,
            expiresIn: 900,
        });

        return { accessToken, refreshToken, expiresIn: 900 };
    }

    /**
     * Logs an admin in with email + password.
     * Locks the account for 15 minutes after 5 consecutive failed attempts.
     */
    async login(email: string, password: string) {
        const existing = await this.db.adminAccount.findUnique({
            where: { email },
        });

        // Always run scrypt, even for unknown emails (using a dummy hash),
        // so response time doesn't reveal whether the email exists.
        const [salt, expected] = (
            existing?.passwordHash ?? "0:" + "00".repeat(64)
        ).split(":");
        const actual = (await derive(password, salt, 64)) as Buffer;

        // Unknown email -> generic 401.
        if (!existing) throw denied();

        // Constant-time password comparison.
        const valid = timingSafeEqual(actual, Buffer.from(expected, "hex"));

        const result = await this.db.$transaction(async (tx) => {
            // Per-admin lock so concurrent attempts can't bypass the
            // failure counter.
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${existing.id}))`;

            // Re-read the admin inside the lock to get fresh lockout data.
            const admin = await tx.adminAccount.findUniqueOrThrow({
                where: { id: existing.id },
            });

            // Still locked out -> reject, even if the password is correct.
            if (admin.lockedUntil && +admin.lockedUntil > Date.now())
                throw new ApiError(429, "RATE_LIMITED", "Try again later");

            // Wrong password: increment failures; lock for 15 minutes
            // once it reaches 5. (If a previous lock just expired,
            // the counter restarts from 1.)
            if (!valid) {
                const failures = (admin.lockedUntil ? 0 : admin.failures) + 1;
                await tx.adminAccount.update({
                    where: { id: admin.id },
                    data: {
                        failures,
                        lockedUntil:
                            failures >= 5
                                ? new Date(Date.now() + 900000) // 15 minutes
                                : null,
                    },
                });
                return null;
            }

            // Correct password: reset failure counter and lock.
            await tx.adminAccount.update({
                where: { id: admin.id },
                data: { failures: 0, lockedUntil: null },
            });

            // Start a new session and issue tokens for it.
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

        // Failed login (the failure count was already saved above).
        if (!result) throw denied();
        return result;
    }

    /**
     * Validates an access token from the Authorization header and returns
     * the session id and admin profile. Throws 401 if anything is wrong.
     */
    async authenticate(header?: string) {
        const key = secret();

        // Verify signature, algorithm, audience and expiry.
        let body;
        try {
            body = jwt.verify(bearer(header), key, {
                algorithms: ["HS256"],
                audience: "fantasyplay-admin",
            });
        } catch {
            throw denied();
        }

        // Payload must be an object containing a session id and admin id.
        if (
            typeof body === "string" ||
            typeof body.sid !== "string" ||
            typeof body.sub !== "string"
        )
            throw denied();

        // The session must exist, belong to this admin and not be revoked.
        const session = await this.db.adminSession.findFirst({
            where: { id: body.sid, adminId: body.sub, revoked: false },
            select: { id: true, admin: { select: fields } },
        });
        if (!session) throw denied();

        return { id: session.id, admin: profile(session.admin) };
    }

    /**
     * Exchanges a refresh token for a new token pair (rotation).
     * Each refresh token works only once. If a used token is replayed,
     * the whole session is revoked (token-theft protection).
     */
    async refresh(raw: string) {
        const hash = digest(raw);

        const result = await this.db.$transaction(async (tx) => {
            // Look up the token by its digest.
            const row = await tx.adminRefreshToken.findUnique({
                where: { digest: hash },
                include: { session: true },
            });

            // Unknown, expired, or belongs to a revoked session.
            if (!row || row.session.revoked || +row.expiresAt <= Date.now())
                return null;

            // Atomically mark the token as used. Only one concurrent
            // request can succeed in claiming it.
            const claimed = await tx.adminRefreshToken.updateMany({
                where: { digest: hash, used: false },
                data: { used: true },
            });

            // Already used -> likely a replay attack: revoke the session.
            if (!claimed.count) {
                await tx.adminSession.update({
                    where: { id: row.sessionId },
                    data: { revoked: true },
                });
                return null;
            }

            // Issue a brand new access + refresh token pair.
            return this.issue(tx, row.session);
        });

        if (!result) throw denied();
        return result;
    }

    /**
     * Logs out by revoking the session. Its access token stops working
     * and its refresh tokens can no longer be used.
     */
    async logout(sessionId: string) {
        await this.db.adminSession.update({
            where: { id: sessionId },
            data: { revoked: true },
        });
    }
}