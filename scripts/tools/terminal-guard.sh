#!/usr/bin/env bash
# NoCowboy terminal OOM guard (root).
#
# Why root: the kernel OOM killer ignores ManagedOOMPreference (that is only for
# systemd-oomd) and picks the process with the highest badness. The only way to
# take a process out of that selection is a negative oom_score_adj, and lowering
# it requires CAP_SYS_RESOURCE.
#
# Policy: the terminal, the compositor and every NoCowboy process (supervisor,
# product, PSI watcher) are never OOM victims. Under real pressure the kernel
# reclaims and throttles them through memory.high and takes the memory from
# disposable processes instead. Nothing NoCowboy-related stops.
#
# Matching is exact on purpose. An earlier version used `pgrep -f "<name>"` for
# every emulator, and `pgrep -f "st"` matched 93 unrelated processes whose
# command line merely contained "st" (systemctl, bun, test, postgres). Each of
# them got `oom_score_adj=-1000`, removing them from OOM selection. So:
#   - short names go through `pgrep -x` (exact comm);
#   - only names whose comm is truncated by the kernel (15 chars) use `-f`,
#     anchored on a path/word boundary, never a bare substring.
#
# Usage:
#   terminal-guard.sh            # apply protection (timer runs this)
#   terminal-guard.sh restore    # undo -1000 left on foreign processes
set -Eeuo pipefail

PROTECT_ADJ="${NOCOWBOY_GUARD_ADJ:--1000}"
TERMINAL_HIGH_PERCENT="${NOCOWBOY_GUARD_TERMINAL_HIGH_PERCENT:-8}"

# Emulators and compositors whose `comm` is short enough for an exact match.
EXACT_NAMES=(
    wezterm wezterm-gui yakuake konsole kitty alacritty foot footclient
    xterm urxvt rxvt st terminator tilix xfce4-terminal lxterminal
    terminology hyper tabby ghostty kgx ptyxis warp-terminal
    plasmashell kwin_wayland
)

# Only names longer than 15 characters: the kernel truncates `comm`.
LONG_NAMES=(
    gnome-terminal-server
)

is_terminal_name() {
    local name="$1" entry
    for entry in "${EXACT_NAMES[@]}"; do
        [ "${entry}" = "${name}" ] && return 0
    done
    return 1
}

set_adj() {
    local pid="$1" adj="$2"
    [ -d "/proc/${pid}" ] || return 0
    printf '%s\n' "${adj}" > "/proc/${pid}/oom_score_adj" 2>/dev/null || true
}

uid_of() {
    awk '/^Uid:/{print $2}' "/proc/$1/status" 2>/dev/null || true
}

comm_of() {
    sed -n '1s/^[0-9]* (\(.*\)) .*/\1/p' "/proc/$1/stat" 2>/dev/null || true
}

cmdline_of() {
    tr '\0' ' ' < "/proc/$1/cmdline" 2>/dev/null || true
}

is_nocowboy() {
    local pid="$1" cmd
    cmd="$(cmdline_of "${pid}")"
    case "${cmd}" in
        *__harness_supervisor__*|*__memory_watch__*) return 0 ;;
    esac
    [ "$(comm_of "${pid}")" = "nocowboy" ]
}

is_protected_process() {
    local pid="$1" comm cmd
    comm="$(comm_of "${pid}")"
    is_terminal_name "${comm}" && return 0
    cmd="$(cmdline_of "${pid}")"
    local entry
    for entry in "${LONG_NAMES[@]}"; do
        case "${cmd}" in
            "${entry}"|*"/${entry} "*|*"/${entry}") return 0 ;;
        esac
    done
    return 1
}

protect_exact() {
    local name="$1" pid
    while IFS= read -r pid; do
        [ -n "${pid}" ] && set_adj "${pid}" "${PROTECT_ADJ}"
    done < <(pgrep -x "${name}" 2>/dev/null || true)
}

protect_anchor() {
    local name="$1" pid
    # Anchored on a path or word boundary; never a bare substring.
    while IFS= read -r pid; do
        [ -n "${pid}" ] && set_adj "${pid}" "${PROTECT_ADJ}"
    done < <(pgrep -f "(^|/| )${name}( |$)" 2>/dev/null || true)
}

cap_cgroup() {
    local cgroup="$1" high="$2" pid="$3"
    [ -n "${cgroup}" ] || return 0
    [ -n "${high}" ] || return 0
    [ -n "${pid}" ] && set_adj "${pid}" "${PROTECT_ADJ}"
    printf '%s\n' "${high}" > "/sys/fs/cgroup${cgroup}/memory.high" 2>/dev/null || true
    printf '%s\n' "${high}" > "/sys/fs/cgroup${cgroup}/memory.swap.high" 2>/dev/null || true
}

apply() {
    local entry pid
    for entry in "${EXACT_NAMES[@]}"; do
        protect_exact "${entry}"
    done
    for entry in "${LONG_NAMES[@]}"; do
        protect_anchor "${entry}"
    done

    # Every NoCowboy process: supervisor, product, PSI watcher.
    protect_anchor "__harness_supervisor__"
    protect_anchor "__memory_watch__"
    protect_exact nocowboy

    local total_kb high=""
    total_kb="$(awk '/^MemTotal:/{print $2}' /proc/meminfo 2>/dev/null || true)"
    if [ -n "${total_kb}" ] && [ "${TERMINAL_HIGH_PERCENT}" -gt 0 ] 2>/dev/null; then
        high=$(( total_kb * 1024 / 100 * TERMINAL_HIGH_PERCENT ))
    fi

    # Registered terminals (authoritative, written by each harness on start).
    local runtime file pid cgroup
    for runtime in /run/user/*; do
        [ -d "${runtime}/nocowboy/terminals" ] || continue
        for file in "${runtime}/nocowboy/terminals"/*.json; do
            [ -e "${file}" ] || continue
            pid="$(sed -n 's/.*"pid":\([0-9][0-9]*\).*/\1/p' "${file}" 2>/dev/null | head -1)"
            cgroup="$(sed -n 's/.*"cgroup":"\([^"]*\)".*/\1/p' "${file}" 2>/dev/null | head -1)"
            if [ -z "${pid}" ] || [ ! -d "/proc/${pid}" ]; then
                rm -f "${file}" 2>/dev/null || true
                continue
            fi
            cap_cgroup "${cgroup}" "${high}" "${pid}"
        done
    done

    # Fallback for terminals with no registration (a harness started before this
    # feature, or a non-NoCowboy one).
    if [ -n "${high}" ]; then
        for entry in "${EXACT_NAMES[@]}"; do
            while IFS= read -r pid; do
                [ -n "${pid}" ] || continue
                cgroup="$(sed -n 's/^0:://p' "/proc/${pid}/cgroup" 2>/dev/null || true)"
                cap_cgroup "${cgroup}" "${high}" "${pid}"
            done < <(pgrep -x "${entry}" 2>/dev/null || true)
        done
    fi
}

# Undo the damage of the substring matcher: a user process still carrying -1000
# that is neither a terminal/compositor nor a NoCowboy process goes back to 0.
# Root processes and any other value are left alone.
restore_foreign() {
    local uid pid adj comm
    uid="$(id -u)"
    for pid in /proc/[0-9]*; do
        pid="${pid#/proc/}"
        adj="$(cat "/proc/${pid}/oom_score_adj" 2>/dev/null || true)"
        [ "${adj}" = "-1000" ] || continue
        [ "$(uid_of "${pid}")" = "${uid}" ] || continue
        is_protected_process "${pid}" && continue
        is_nocowboy "${pid}" && continue
        set_adj "${pid}" 0
        echo "terminal-guard: restored oom_score_adj=0 for pid ${pid} ($(comm_of "${pid}"))"
    done
}

case "${1:-apply}" in
    restore) restore_foreign ;;
    apply) apply ;;
    *) echo "usage: terminal-guard.sh [apply|restore]" >&2; exit 2 ;;
esac

exit 0
