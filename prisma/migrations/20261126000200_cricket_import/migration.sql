-- AlterTable
ALTER TABLE "CricketMatch" ADD COLUMN     "dashboardSelected" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "follow" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "CricketCatalogSeries" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "fixtures" JSONB,
    "refreshedAt" TIMESTAMPTZ(3),

    CONSTRAINT "CricketCatalogSeries_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "CricketDay" ADD COLUMN "adminBudget" INTEGER;
