# Releasing NoCowboy

NoCowboy is a closed-source commercial product. Releases are built **locally** and
distributed as archives (Linux x64, macOS arm64); the repository stays private and
nothing is published to npm, GitHub Releases or any public registry.

## Prerequisites

- bun 1.3.14 (`~/.bun/bin/bun`) — the runtime version pinned for builds;
- `tar`, `zip`, `sha256sum`;
- a clean `master` working tree.

## Steps

1. **Version** — the single source of truth is `packages/opencode/package.json`
   (`"version"`). Bump it, add an entry to `docs/CHANGELOG.md`, regenerate docs:
   `bun run docs:gen` then `bun run docs:check`.
2. **Gates** — `bun turbo typecheck`; `bun run --cwd packages/opencode test`
   (never a bare `bun test` from the repository root).
3. **Build** — `cd packages/opencode && NOCOWBOY_RELEASE=true bun run build`.
   Release mode produces `dist/nocowboy-linux-x64.tar.gz` and
   `dist/nocowboy-darwin-arm64.zip`, stamps `install.sh` inside each archive with
   the version from `package.json`, and writes `dist/SHA256SUMS`.
4. **Smoke** — unpack the linux archive into an empty directory, run
   `HOME=$(mktemp -d) ./install.sh`, then `~/.nocowboy/bin/nocowboy --version`
   must print the released version and `nocowboy --help` must print usage.
5. **Tag** — `git tag -a v<version> -m "v<version>"` on the release commit.
6. **Delivery** — archives + `SHA256SUMS` go to the closed channel
   (`https://nocowboy.pro/download`, served from our host). Publishing to the site
   is done by the owner's explicit word.

## What not to do

- Do not run `npm publish --access public`: the package is closed (commercial
  license, see `LICENSE.md`).
- Do not push sources to a public repository. The MIT notice for inherited
  Kilo Code / opencode portions lives in `THIRD-PARTY-NOTICES.md` and must stay
  in every archive distribution (`config/` + `LICENSE.md` + `THIRD-PARTY-NOTICES.md`).
- Do not publish a release without `SHA256SUMS` and a smoke check.
