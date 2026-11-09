# Runbook

## Deploy

The image is pinned in deploy/docker-compose.yml. Roll back by redeploying the
previous tag.

## Database

The pool size comes from DB_POOL_SIZE in .env.example. Raise it only together
with a matching database connection limit.
