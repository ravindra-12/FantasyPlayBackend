import { createClient } from "redis";
import { ApiError } from "./shared/api-error.js";
import { createHash } from "node:crypto";

const redis = createClient({
  url: process.env.REDIS_URL ?? "redis://127.0.0.1:6379",
  disableOfflineQueue: true,
  socket: { connectTimeout: 1500, reconnectStrategy: false },
});
redis.on("error", () => {});
let connecting: Promise<unknown> | undefined;
async function connected() {
  if (!redis.isReady) {
    connecting ??= redis.connect().finally(() => {
      connecting = undefined;
    });
    await connecting;
  }
  return redis;
}
export async function redisReady() {
  await (await connected()).ping();
}
export async function rateLimit(key: string, max: number) {
  let count;
  try {
    const client = await connected();
    count = Number(
      await client.eval(
        "local n=redis.call('INCR',KEYS[1]); if n==1 then redis.call('EXPIRE',KEYS[1],60) end; return n",
        {
          keys: [
            "fantasyplay:limit:" +
              createHash("sha256").update(key).digest("hex"),
          ],
          arguments: [],
        },
      ),
    );
  } catch {
    throw new ApiError(503, "SERVICE_UNAVAILABLE", "Rate limiter unavailable");
  }
  if (count > max) throw new ApiError(429, "RATE_LIMITED", "Try again later");
}
