BEGIN;
CREATE TABLE orgs (
  id TEXT PRIMARY KEY
);
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id)
);
CREATE INDEX users_org_idx ON users (org_id);
COMMIT;
