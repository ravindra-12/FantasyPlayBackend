-- CreateTable
CREATE TABLE "CricketMatch" (
    "id" UUID NOT NULL,
    "summary" JSONB NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "squadAt" TIMESTAMPTZ(3),
    "scorecard" JSONB,
    "scoreAt" TIMESTAMPTZ(3),
    "finalHash" TEXT,
    "finalized" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "CricketMatch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CricketPlayer" (
    "id" UUID NOT NULL,
    "profile" JSONB NOT NULL,

    CONSTRAINT "CricketPlayer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CricketMember" (
    "matchId" UUID NOT NULL,
    "playerId" UUID NOT NULL,
    "team" TEXT NOT NULL,

    CONSTRAINT "CricketMember_pkey" PRIMARY KEY ("matchId","playerId")
);

-- CreateTable
CREATE TABLE "CricketJob" (
    "key" TEXT NOT NULL,
    "due" TIMESTAMPTZ(3) NOT NULL,
    "token" TEXT,
    "failures" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CricketJob_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "CricketDay" (
    "day" TEXT NOT NULL,
    "charged" INTEGER NOT NULL DEFAULT 0,
    "estimatedHits" INTEGER NOT NULL DEFAULT 0,
    "reportedHits" INTEGER,
    "reportedLimit" INTEGER,
    "credits" INTEGER,
    "exhausted" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "CricketDay_pkey" PRIMARY KEY ("day")
);

-- CreateTable
CREATE TABLE "CricketAttempt" (
    "id" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "cost" INTEGER NOT NULL,
    "outcome" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CricketAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CricketAttempt_day_endpoint_idx" ON "CricketAttempt"("day", "endpoint");

-- AddForeignKey
ALTER TABLE "CricketMember" ADD CONSTRAINT "CricketMember_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "CricketMatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CricketMember" ADD CONSTRAINT "CricketMember_playerId_fkey" FOREIGN KEY ("playerId") REFERENCES "CricketPlayer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CricketJob" ADD COLUMN "requested" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "CricketJob" ADD COLUMN "points" JSONB, ADD COLUMN "pointsAt" TIMESTAMPTZ(3);
ALTER TABLE "CricketDay" ADD COLUMN "blockedUntil" TIMESTAMPTZ(3);
