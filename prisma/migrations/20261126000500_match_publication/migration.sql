CREATE TYPE "MatchPublication" AS ENUM ('ACTIVE','INACTIVE','ARCHIVED');
ALTER TABLE "CricketMatch" ADD COLUMN "publication" "MatchPublication" NOT NULL DEFAULT 'INACTIVE';
UPDATE "CricketMatch" m SET "publication"='ACTIVE' FROM "CricketCatalogSeries" s
WHERE m."seriesId"=s.id AND s.status='ACTIVE' AND m.summary->'fantasyEnabled'='true'::jsonb;
