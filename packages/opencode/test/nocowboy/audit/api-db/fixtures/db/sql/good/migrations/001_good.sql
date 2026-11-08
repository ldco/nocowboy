BEGIN;
CREATE TABLE orgs (
  id INTEGER PRIMARY KEY
);
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES orgs(id)
);
CREATE INDEX idx_users_org_id ON users (org_id);
COMMIT;
