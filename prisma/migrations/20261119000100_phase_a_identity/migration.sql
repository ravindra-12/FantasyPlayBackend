CREATE TYPE "UserStatus" AS ENUM ('ACTIVE','BLOCKED','DELETION_REQUESTED');
ALTER TABLE "User" ALTER COLUMN "email" DROP NOT NULL,
  ADD COLUMN "phone" TEXT,
  ADD COLUMN "avatar" BYTEA,
  ADD COLUMN "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE';
CREATE UNIQUE INDEX "User_phone_key" ON "User"("phone");
CREATE TABLE "OtpVerification" (
  "phone" TEXT PRIMARY KEY, "digest" TEXT NOT NULL, "sentAt" TIMESTAMPTZ(3) NOT NULL,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL, "attempts" INTEGER NOT NULL DEFAULT 0,
  "windowStart" TIMESTAMPTZ(3) NOT NULL, "sends" INTEGER NOT NULL
);
CREATE INDEX "OtpVerification_expiresAt_idx" ON "OtpVerification"("expiresAt");
CREATE TABLE "UserSession" (
  "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "revoked" BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX "UserSession_userId_revoked_idx" ON "UserSession"("userId","revoked");
CREATE TABLE "RefreshToken" (
  "digest" TEXT PRIMARY KEY, "sessionId" TEXT NOT NULL REFERENCES "UserSession"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL, "used" BOOLEAN NOT NULL DEFAULT false
);
CREATE INDEX "RefreshToken_sessionId_idx" ON "RefreshToken"("sessionId");
CREATE TABLE "UserSettings" (
  "userId" TEXT PRIMARY KEY REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "notificationsEnabled" BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE "UserStatusHistory" (
  "id" TEXT PRIMARY KEY, "userId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "status" "UserStatus" NOT NULL, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "UserStatusHistory_userId_createdAt_idx" ON "UserStatusHistory"("userId","createdAt");
