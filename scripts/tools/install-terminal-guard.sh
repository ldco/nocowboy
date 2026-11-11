#!/usr/bin/env bash
# Install the NoCowboy terminal OOM guard (root).
#
# Deliberately bash, not TypeScript: this runs as root, and root's PATH does not
# contain the user's bun. A shipped feature must install with tools that exist
# everywhere.
#
# Usage (one command; elevation is requested through the desktop's polkit
# dialog when one is available, otherwise through sudo in the terminal):
#   bash scripts/tools/install-terminal-guard.sh
#
# Idempotent. Removes with:
#   sudo systemctl disable --now nocowboy-terminal-guard.timer
#   sudo rm -f /etc/systemd/system/nocowboy-terminal-guard.{service,timer} \
#              /usr/local/lib/nocowboy/terminal-guard.sh
set -Eeuo pipefail

LIB="/usr/local/lib/nocowboy"
UNITS="/etc/systemd/system"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GUARD="${HERE}/terminal-guard.sh"

# One command for the user: request elevation ourselves instead of telling them
# to type a second line. In a desktop session polkit shows its own dialog —
# the human enters the password there, which is the only supported way an agent
# can obtain root: it cannot authorise itself. Without a desktop, fall back to
# sudo in the terminal.
if [ "$(id -u)" -ne 0 ]; then
    if command -v pkexec >/dev/null 2>&1 && { [ -n "${DISPLAY:-}" ] || [ -n "${WAYLAND_DISPLAY:-}" ]; }; then
        exec pkexec bash "$0" "$@"
    fi
    if command -v sudo >/dev/null 2>&1; then
        exec sudo --preserve-env=NOCOWBOY_GUARD_ADJ,NOCOWBOY_GUARD_TERMINAL_HIGH_PERCENT \
            bash "$0" "$@"
    fi
    echo "install-terminal-guard: root is required (pkexec/sudo unavailable)" >&2
    exit 1
fi

if [ ! -f "${GUARD}" ]; then
    echo "install-terminal-guard: missing ${GUARD}" >&2
    exit 1
fi

install -d -m 755 "${LIB}"
install -m 755 "${GUARD}" "${LIB}/terminal-guard.sh"

cat > "${UNITS}/nocowboy-terminal-guard.service" <<SERVICE
[Unit]
Description=NoCowboy terminal OOM guard (terminal and NoCowboy are never OOM victims)

[Service]
Type=oneshot
ExecStart=${LIB}/terminal-guard.sh
SERVICE

cat > "${UNITS}/nocowboy-terminal-guard.timer" <<TIMER
[Unit]
Description=NoCowboy terminal OOM guard timer

[Timer]
OnBootSec=10s
OnUnitActiveSec=10s
Unit=nocowboy-terminal-guard.service

[Install]
WantedBy=timers.target
TIMER

systemctl daemon-reload
systemctl enable --now nocowboy-terminal-guard.timer
systemctl start nocowboy-terminal-guard.service

echo "install-terminal-guard: installed ${LIB}/terminal-guard.sh"
echo "install-terminal-guard: timer nocowboy-terminal-guard.timer (every 10s)"
echo "install-terminal-guard: terminal, compositor and NoCowboy processes are now exempt from kernel OOM"
