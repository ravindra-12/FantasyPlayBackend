import { z } from "zod";
const text = z.string();
export const profile = z.object({
    id: text,
    phone: text.nullable(),
    email: text.nullable(),
    name: text.nullable(),
    createdAt: text,
});
export const settings = z.strictObject({ notificationsEnabled: z.boolean() });
const page = z.coerce.number().int().min(1).max(1000000).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(20);
export const historyQuery = z.strictObject({ page, limit });
export const updateProfile = z.strictObject({
    name: text.trim().min(1).max(80),
});
