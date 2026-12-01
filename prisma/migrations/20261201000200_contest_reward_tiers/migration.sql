ALTER TABLE "Contest" ADD COLUMN "rewardTiers" JSONB NOT NULL DEFAULT '[]'::jsonb;
