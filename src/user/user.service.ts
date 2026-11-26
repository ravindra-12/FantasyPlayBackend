import type { PrismaClient } from "@prisma/client";
import sharp from "sharp";
import { ApiError } from "../shared/api-error.js";
export const publicFields = {
    id: true,
    phone: true,
    email: true,
    name: true,
    createdAt: true,
} as const;

export class UserService {
    constructor(private db: PrismaClient) {}
    profile(id: string) {
        return this.db.user.findUniqueOrThrow({
            where: { id },
            select: publicFields,
        });
    }
    updateProfile(id: string, name: string) {
        return this.db.user.update({
            where: { id },
            data: { name },
            select: publicFields,
        });
    }
    settings(userId: string, data: { notificationsEnabled?: boolean } = {}) {
        return this.db.userSettings.upsert({
            where: { userId },
            create: { userId, ...data },
            update: data,
            select: { notificationsEnabled: true },
        });
    }
    async storeAvatar(id: string, file?: Express.Multer.File) {
        if (!file) throw new ApiError(400, "INVALID_IMAGE", "Avatar required");
        let avatar: Buffer;
        try {
            const image = sharp(file.buffer, { limitInputPixels: 16000000 });
            const { format } = await image.metadata();
            if (
                !["jpeg", "png", "webp"].includes(format ?? "") ||
                file.mimetype !== "image/" + format
            )
                throw Error();
            avatar = await image
                .rotate()
                .resize(256, 256, { fit: "cover" })
                .webp()
                .toBuffer();
        } catch {
            throw new ApiError(400, "INVALID_IMAGE", "Invalid avatar");
        }
        await this.db.user.update({
            where: { id },
            data: { avatar: new Uint8Array(avatar) },
            select: { id: true },
        });
    }
    async avatar(id: string) {
        const u = await this.db.user.findUniqueOrThrow({
            where: { id },
            select: { avatar: true },
        });
        if (!u.avatar) throw new ApiError(404, "NOT_FOUND", "Avatar missing");
        return Buffer.from(u.avatar);
    }
    stats() {
        return { matchesPlayed: 0, contestsJoined: 0 };
    }
    history() {
        return { items: [], total: 0 };
    }
    async requestDeletion(userId: string) {
        await this.db.$transaction(async (tx) => {
            const changed = await tx.user.updateMany({
                where: { id: userId, status: "ACTIVE" },
                data: { status: "DELETION_REQUESTED" },
            });
            if (changed.count)
                await tx.userStatusHistory.create({
                    data: { userId, status: "DELETION_REQUESTED" },
                });
            await tx.userSession.updateMany({
                where: { userId },
                data: { revoked: true },
            });
        });
    }
}
