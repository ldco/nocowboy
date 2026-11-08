BEGIN;
CREATE TABLE "Org" ("id" TEXT PRIMARY KEY);
CREATE TABLE "User" (
  "id" TEXT PRIMARY KEY,
  "orgId" TEXT NOT NULL,
  FOREIGN KEY ("orgId") REFERENCES "Org"("id")
);
CREATE INDEX "User_orgId_idx" ON "User"("orgId");
COMMIT;
