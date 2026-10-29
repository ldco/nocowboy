# Desktop (system) notifications

## What

The TUI now raises real OS notifications when a turn finishes, when the agent
asks a question or requests a permission, and when a session fails. On Linux the
notification goes through the desktop's notification daemon
(`org.freedesktop.Notifications`), so it appears in KDE Plasma, GNOME, XFCE,
Cinnamon, MATE and any other desktop that implements the freedesktop spec.

The terminal escape-sequence notification that existed before is still there as
a fallback: SSH sessions, bare TTYs and machines without a D-Bus session never
try to reach a desktop daemon.

## Why

Until now "attention" notifications only used the terminal's own notification
protocol. That is invisible when the terminal is behind another window — which
is exactly when the user needs to know that a 20-minute turn finished, or that
the agent is blocked on a permission prompt. The desktop daemon is the
distro-independent way to reach the user.

## How it works

### Backends

`packages/opencode/src/cli/cmd/tui/desktop-notification.ts` (new) resolves, once
per process, an ordered backend list:

| Platform | Order | Gate |
|---|---|---|
| Linux | `notify-send` → `gdbus call` | `DBUS_SESSION_BUS_ADDRESS`, or `$XDG_RUNTIME_DIR/bus` |
| macOS | `osascript` | `osascript` on `PATH` |
| Windows | none (terminal fallback) | — |
| SSH / no bus | none (terminal fallback) | — |

`notify-send` is the reference libnotify client and is what KDE/GNOME ship.
`gdbus` covers systems where libnotify is not installed but GLib is. Failed
backends are retried twice and disabled for the process lifetime after three
consecutive failures, so a broken daemon cannot spawn processes forever.

Arguments are always passed as an argv array — no shell is involved, so a
session title containing quotes, `$HOME` or backticks is inert. Titles and
messages are stripped of ANSI sequences and control characters, then capped
(120 / 240 characters). `gdbus` arguments are emitted as escaped GVariant
string literals; `osascript` receives title and message as script arguments, not
interpolated source.

Every backend invocation is bounded by a 2 s timeout and returns a result
object; it never throws into the event loop. A single `send()` may try two
backends, so the worst case before the terminal fallback is ~4 s, but callers
are fire-and-forget (`void api.attention.notify(...)`), so the UI is never
blocked. Urgency is carried both by `notify-send --urgency=` and by the
`urgency` hint in the `gdbus` `a{sv}` dictionary.

### Delivery path

`createTuiAttention` (`packages/opencode/src/cli/cmd/tui/attention.ts`) gained an
optional `desktop` host. When `attention.desktop` is enabled and a notifier is
present, the desktop daemon is tried first and the terminal escape is used only
if it fails. `attention.enabled` now defaults to `true`, `attention.notifications`
to `true`, `attention.desktop` to `true`, and `attention.sound` to `false`: the
user gets notifications out of the box without the TUI beeping on every turn.

`NOCOWBOY_DESKTOP_NOTIFICATIONS=0` (also `false`, `off`, `no`) disables the
desktop backend while keeping terminal notifications. Set this in CI and
scripted sessions.

### Events

The internal notifications plugin (`feature-plugins/system/notifications.ts`)
maps events to desktop metadata:

| Event | Message | Icon | Urgency |
|---|---|---|---|
| `session.turn.close` (`completed`) | Session done | `dialog-information` | normal |
| `question.asked` | Question needs input | `dialog-question` | normal |
| `permission.asked` | Permission needs input | `dialog-password` | critical |
| `session.error` | error summary | `dialog-error` | critical |

Subagent sessions keep sound-only behaviour; they never raise a desktop
notification. Notifications for a focused terminal are suppressed (`when:
"blurred"`), except when focus tracking is unavailable — then the notification
is delivered rather than lost.

### Configuration

```jsonc
// tui.json / tui.jsonc
{
  "attention": {
    "enabled": true,
    "notifications": true,
    "desktop": true,
    "sound": false
  }
}
```

## Verification

- `packages/opencode/test/cli/cmd/tui/desktop-notification.test.ts` — backend
  detection, D-Bus gating, argv escaping, fallback chain, failure accounting,
  env kill switch.
- `packages/opencode/test/cli/cmd/tui/attention.test.ts` — desktop-first
  delivery, terminal fallback, `attention.desktop: false`.
- `packages/opencode/test/cli/cmd/tui/notifications.test.ts` — icon/urgency per
  event and subagent suppression.
- Live check on KDE Plasma 6 (Wayland): `detectDesktopNotificationBackend` →
  `notify-send`; `send()` returned `{ ok: true, backend: "notify-send" }`, i.e.
  the D-Bus notification daemon accepted the call with exit code 0. The `gdbus`
  argv emitted by `desktopNotificationArgv` was also executed verbatim and the
  daemon answered `(uint32 15,)`.
