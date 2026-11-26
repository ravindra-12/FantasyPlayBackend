import { z } from "zod";
const text = z.string();
const phone = text
    .regex(/^\+[1-9]\d{7,14}$/)
    .describe("International phone number with country code");
export const phoneInput = z.strictObject({
    phone: z.preprocess(
        (v) => (typeof v === "string" ? v.trim().replace(/[ ()-]/g, "") : v),
        phone,
    ),
});
export const tokens = z.object({
    accessToken: text,
    refreshToken: text,
    expiresIn: z.number(),
});
const otp = text.regex(/^\d{6}$/);
export const challengeOutput = z.object({
    otp: otp
        .describe("Returned in development and test environments")
        .optional(),
});
export const verifyInput = phoneInput.extend({ code: otp });
export const refreshInput = z.strictObject({
    refreshToken: text.regex(/^[A-Za-z0-9_-]{64}$/),
});
