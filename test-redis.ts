
import "dotenv/config";
import { createClient } from "redis";

async function testRedis() {
  const url = process.env.REDIS_URL;

  if (!url) {
    throw new Error("REDIS_URL is missing in .env");
  }

  const client = createClient({
    url,
    socket: {
      connectTimeout: 10000,
      reconnectStrategy: false,
    },
  });

  client.on("error", (error) => {
    console.error("Redis error:", error.message);
  });

  try {
    await client.connect();

    console.log("Connected to Redis Cloud!");
    console.log("PING:", await client.ping());
  } catch (error) {
    console.error("Connection failed:", error);
    process.exitCode = 1;
  } finally {
    if (client.isOpen) {
      await client.quit();
    }
  }
}

testRedis();
