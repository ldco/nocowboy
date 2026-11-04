# Provider balance dashboard

## Problem

The Info tab showed one line: `Balance (DeepSeek) $18.30 (×1 normal) ⟳`. It only
read the provider behind the current model. OpenRouter and other connected
accounts were invisible unless the user opened config files, and a raw number
said nothing about spend, rate limits, or how long the balance would last.

## What shipped

The balance line is now an entry point to a financial dashboard:

- click the label, the amount, or press `Enter` while the Info tab is active
  (the prompt editor keeps `Enter` whenever it is focused);
- `alt+b` opens the same dialog from anywhere and the `Provider balances`
  command is in the palette;
- the `⟳` icon on the Info line still refreshes only the current provider.

The dialog lists every connected provider plus every provider that has a
balance adapter (disconnected rows read `не подключен`). It shows the balance,
the DeepSeek peak/off-peak tier, the last-update age, and — per provider — the
statistics that provider actually exposes. The footer aggregates available USD,
reported spend for today/week/month, the most-used provider, and a projected
number of days at the current burn rate. Non-USD balances are shown separately
and never converted.

`r` refreshes, `c` opens the existing provider settings dialog, `↑/↓` moves the
selection, `Enter` expands a provider (statistics plus a seven-day chart), and
`esc` closes.

## Provider API research

| Provider | Endpoint | What it returns | Used for |
|---|---|---|---|
| DeepSeek | `GET /user/balance` | `balance_infos[]` with `total_balance`, `granted_balance`, `topped_up_balance`, currency | balance, grant/topped-up split |
| DeepSeek | `GET /v1/models` | `x-ratelimit-limit-*` / `x-ratelimit-remaining-*` response headers | request/token rate limits |
| OpenRouter | `GET /api/v1/credits` | `total_credits`, `total_usage` | available balance |
| OpenRouter | `GET /api/v1/key` | `usage`, `usage_daily`, `usage_weekly`, `usage_monthly`, `limit`, `limit_remaining`, `is_free_tier` | spend windows, key cap, free tier |
| Kimi | `GET /v1/users/me/balance` | `available_balance`, `voucher_balance`, `cash_balance` | balance, grant/topped-up split |
| Anthropic, OpenAI, others | no public balance endpoint | — | row reads `Баланс недоступен через API` |

The secondary stats requests are gated behind `withStats`, so the lightweight
Info-tab readout still makes exactly one request per provider.

## History

No provider exposes historical usage, so the dashboard records one snapshot per
provider per UTC day under `Global.Path.state/balance-history.json` (14 days
retained). All providers from one refresh are merged in a single read-modify-write
under a `Flock` file lock, so two windows refreshing at once cannot drop each
other's points. OpenRouter snapshots include cumulative spend, which produces a
real daily-spend series. Balance-only providers get a balance trend instead of a
fabricated spend of zero. A corrupt history file is treated as empty.

Kimi returns no currency field: `api.moonshot.ai` bills in USD and
`api.moonshot.cn` in CNY. The adapter derives the currency from the host, and a
configured provider id/name (`moonshotai-cn`) supplies the hint when a corporate
proxy hides the region.

## Failure handling

`BalanceDetails` carries a `BalanceErrorCode` (`no_key`, `unauthorized`,
`rate_limited`, `unsupported`, `network`, `parse`, `http`) and the UI maps it to
Russian text. One provider failing never breaks the dialog: every fetch is
independent and the row shows `[r] обновить`. Malformed `granted`/`topped-up`
numbers are dropped instead of rendering `NaN`. When auto-refresh is disabled in
Settings, the dialog says so instead of silently going stale.

## Settings

The Settings tab has a new `Баланс` section:

- `balance.auto_refresh` — refresh the open dashboard on a timer (default on);
- `balance.refresh_minutes` — interval in minutes (default 5);
- `balance.warning_usd` / `balance.error_usd` — color thresholds (default 10 / 3);
- `balance.hidden_providers` — comma-separated provider ids to omit.

All four are optional config keys, nullable so the Settings tab can clear them.

## Files

- `src/nocowboy/provider-balance.ts` — adapters, error codes, money formatting.
- `src/nocowboy/provider-balance-dashboard.ts` — pure provider plan, aggregation,
  history series, Russian relative time.
- `src/nocowboy/provider-balance-history.ts` — local seven-day snapshot store.
- `src/nocowboy/cli/cmd/tui/feature-plugins/sidebar/balance-dialog.tsx` — dialog.
- `src/nocowboy/cli/cmd/tui/feature-plugins/sidebar/context.tsx` — clickable line,
  `Enter`/`alt+b` entry points.
- `src/config/config.ts`, `settings-config-model.ts`, `i18n-catalog.ts`,
  `keybind.ts` — schema, settings rows, Russian copy, binding.

## Tests

- `test/nocowboy/provider-balance.test.ts` — legacy shape preserved, detail
  parsing, stats merge, error-code mapping.
- `test/nocowboy/provider-balance-dashboard.test.ts` — provider plan, aliases,
  hidden providers, totals, projections, six-day spend deltas, Russian plurals.
- `test/nocowboy/provider-balance-history.test.ts` — upsert/prune/window,
  burn-rate estimation, locked concurrent batches, real-file round trip,
  corrupt-file recovery.
- `test/cli/tui/balance-dialog.test.tsx` — headless render with a connected
  DeepSeek and a disconnected provider in the Russian locale.
