CREATE TYPE "SeriesStatus" AS ENUM ('DRAFT', 'ACTIVE', 'INACTIVE', 'ARCHIVED');
ALTER TABLE "CricketCatalogSeries" ADD COLUMN "status" "SeriesStatus" NOT NULL DEFAULT 'DRAFT';
ALTER TABLE "CricketMatch" ADD COLUMN "seriesId" UUID;
INSERT INTO "CricketCatalogSeries" ("id","name")
SELECT DISTINCT ON (sid) sid, COALESCE(NULLIF(summary->>'seriesName',''),sid::text)
FROM (SELECT (summary->>'series_id')::uuid AS sid, summary FROM "CricketMatch"
WHERE (summary->>'series_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') m
ORDER BY sid, NULLIF(summary->>'seriesName','') NULLS LAST ON CONFLICT ("id") DO NOTHING;
UPDATE "CricketMatch" m SET "seriesId"=s.id FROM "CricketCatalogSeries" s WHERE lower(m.summary->>'series_id')=s.id::text;
CREATE INDEX "CricketMatch_seriesId_idx" ON "CricketMatch"("seriesId");
ALTER TABLE "CricketMatch" ADD CONSTRAINT "CricketMatch_seriesId_fkey" FOREIGN KEY ("seriesId") REFERENCES "CricketCatalogSeries"("id") ON DELETE SET NULL ON UPDATE CASCADE;
