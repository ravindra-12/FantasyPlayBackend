// Preserve local read availability when the shared Redis limiter is down.
// Bound memory by refusing new IPs when the per-minute fallback map is full.
import { ApiError } from "../shared/api-error.js";
export function fallbackReadLimiter() {
    let window = -1;
    const counts = new Map<string, number>();
    return (ip: string) => {
        const minute = Math.floor(Date.now() / 60000);
        if (window !== minute) {
            counts.clear();
            window = minute;
        }
        const count = counts.get(ip) ?? 0;
        if (count >= 240 || (!count && counts.size >= 10000))
            throw new ApiError(429, "RATE_LIMITED", "Try again later");
        counts.set(ip, count + 1);
    };
}
