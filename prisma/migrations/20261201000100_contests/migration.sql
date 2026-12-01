CREATE TABLE "Contest" (
"id" UUID PRIMARY KEY, "matchId" UUID NOT NULL REFERENCES "CricketMatch"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
"name" TEXT NOT NULL, "description" TEXT NOT NULL, "capacity" INTEGER NOT NULL CHECK ("capacity">0),
"entriesPerUser" INTEGER NOT NULL CHECK ("entriesPerUser">0 AND "entriesPerUser"<="capacity"),
"reward" TEXT NOT NULL, "deadline" TIMESTAMPTZ(3) NOT NULL, "published" BOOLEAN NOT NULL DEFAULT false,
"createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "Contest_matchId_published_deadline_idx" ON "Contest"("matchId","published","deadline");
