import { createApp } from "./http.js";
import { Identity } from "./auth/auth.service.js";
import { prisma } from "./lib/prisma.js";

export const app = createApp(new Identity(prisma));
