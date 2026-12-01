import "dotenv/config";
import { setTimeout as sleep } from "node:timers/promises";
import { prisma } from "../lib/prisma.js";
import { cricketConfig } from "./config.js";
import { CricApi, id } from "./provider.js";
import { closeRedis } from "../infra.js";
import { command, CricketWorker, enqueue, usage } from "./sync.js";

async function main() {
    const c = cricketConfig();
    const [action, arg] = process.argv.slice(2);
    if (action === "usage") {
        console.log(JSON.stringify(await usage(prisma, c)));
        return;
    }
    if (action === "points") {
        const matchId = id.parse(arg),
            ruleset = Number(process.argv[4]);
        if (
            (!c.ids.includes(matchId) &&
                !(await prisma.cricketMatch.findFirst({
                    where: { id: matchId, dashboardSelected: true },
                    select: { id: true },
                }))) ||
            !Number.isSafeInteger(ruleset) ||
            ruleset < 0
        )
            throw Error();
        const result = await prisma.cricketJob.findUnique({
            where: { key: ["match_points", matchId, ruleset].join(":") },
            select: { points: true, pointsAt: true },
        });
        console.log(JSON.stringify(result));
        return;
    }
    if (action === "queue") {
        console.log(await enqueue(prisma, c, command.parse(JSON.parse(arg))));
        return;
    }
    if (action && action !== "run") throw Error();
    const worker = new CricketWorker(
        prisma,
        c,
        new CricApi(
            process.env.CRICK_API_KEY ?? "",
            fetch,
            process.env.CRICKET_API_BASE_URL,
        ),
    );
    const stop = new AbortController();
    for (const sig of ["SIGTERM", "SIGINT"] as const)
        process.once(sig, () => stop.abort());
    let nextScheduled = 0;
    while (!stop.signal.aborted) {
        try {
            const now = Date.now(),
                pendingOnly = now < nextScheduled;
            await worker.tick(pendingOnly);
            if (!pendingOnly) nextScheduled = now + c.tickMs;
        } catch {
            console.error("Cricket sync unavailable; the worker will retry.");
        }
        await sleep(Math.min(c.tickMs, c.queueMs), undefined, {
            signal: stop.signal,
        }).catch(() => {});
    }
}
main()
    .catch(() => {
        console.error(
            "Cricket operator command failed. Check configuration and database availability.",
        );
        process.exitCode = 1;
    })
    .finally(async () => {
        await Promise.all([prisma.$disconnect(), closeRedis()]);
    });
