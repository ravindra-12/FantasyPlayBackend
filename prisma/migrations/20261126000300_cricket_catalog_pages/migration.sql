-- CreateTable
CREATE TABLE "CricketCatalogPage" (
    "key" TEXT NOT NULL,
    "fixtures" JSONB NOT NULL,
    "fetchedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CricketCatalogPage_pkey" PRIMARY KEY ("key")
);
