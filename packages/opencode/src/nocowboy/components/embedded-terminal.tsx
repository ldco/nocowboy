/**
 * Embedded terminal: a real PTY running lazygit/lazysql/Posting inside a panel
 * of the NoCowboy TUI. The child never replaces the app; it draws into an
 * xterm-headless grid that is snapshotted per frame and rendered as text spans.
 *
 * Keys are intercepted at the keymap layer with high priority, so Tab/leader
 * bindings reach the child instead of cycling agents. Ctrl+C and Ctrl+B stay
 * with NoCowboy; Ctrl+\ returns to the tabs.
 */
import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js"
import { Terminal } from "@xterm/headless"
import type { BoxRenderable, MouseEvent, TextRenderable } from "@opentui/core"
import type { RGBA, StyledText } from "@opentui/core"
import { useTheme } from "@tui/context/theme"
import { t } from "@tui/context/i18n"
import { useOpencodeKeymap } from "@tui/keymap"
import { useDialog } from "@tui/ui/dialog"
import { usePaste, useRenderer } from "@opentui/solid"
import { spawn as spawnPty, type Proc } from "#pty"
import { snapshot } from "@/nocowboy/terminal/buffer"
import { BLANK, styledLine } from "@/nocowboy/terminal/render"
import { detachKey, mouseSequence, reserved } from "@/nocowboy/terminal/input"
import type { ClickContext } from "@/nocowboy/terminal/lazysql"

export type EmbeddedTerminalProps = {
  command: string
  args: string[]
  cwd: string
  onDetach?: () => void
  onExit?: (code: number) => void
  /** Test seam: replace the PTY spawner. */
  spawn?: typeof spawnPty
  /** Tool-specific bridge: a click may need a shortcut after the focus event. */
  clickKey?: (ctx: ClickContext) => string | undefined
  /** Map wheel up/down to arrow keys (lazygit has no usable wheel in a PTY). */
  wheelKeys?: boolean
}

function env() {
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue
    if (key === "NOCOWBOY_SERVER_PASSWORD" || key === "NOCOWBOY_SERVER_USERNAME") continue
    next[key] = value
  }
  next["TERM"] = "xterm-256color"
  next["COLORTERM"] = "truecolor"
  if (!next["LANG"]) next["LANG"] = "C.UTF-8"
  return next
}

function TerminalLine(props: { content: () => StyledText; fg: string | RGBA }) {
  let text: TextRenderable | undefined
  const apply = () => {
    if (text) text.content = props.content()
  }
  createEffect(apply)
  return (
    <text
      ref={(value) => {
        text = value
        apply()
      }}
      wrapMode="none"
      fg={props.fg}
    />
  )
}

export function EmbeddedTerminal(props: EmbeddedTerminalProps) {
  const { theme } = useTheme()
  const keymap = useOpencodeKeymap()
  const dialog = useDialog()
  const renderer = useRenderer()

  let box: BoxRenderable | undefined
  let term: Terminal | undefined
  let proc: Proc | undefined
  let disposers: Array<{ dispose(): void }> = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let pressed = false

  const [size, setSize] = createSignal({ cols: 80, rows: 24 })
  const [version, setVersion] = createSignal(0)
  const [exited, setExited] = createSignal<number | undefined>(undefined)
  const [error, setError] = createSignal<string | undefined>(undefined)

  const rows = createMemo(() => Array.from({ length: size().rows }, (_, index) => index))
  const styled = createMemo<StyledText[]>(() => {
    version()
    const current = term
    return current ? snapshot(current, size().rows).map(styledLine) : []
  })

  function schedule() {
    if (timer) return
    timer = setTimeout(() => {
      timer = undefined
      setVersion((value) => value + 1)
    }, 33)
  }

  function stop(kill: boolean) {
    for (const disposable of disposers) disposable.dispose()
    disposers = []
    if (kill) proc?.kill()
    proc = undefined
  }

  function start() {
    stop(true)
    term?.dispose()
    setError(undefined)
    setExited(undefined)

    const { cols, rows } = size()
    term = new Terminal({
      cols,
      rows,
      scrollback: 0,
      allowProposedApi: true,
      disableStdin: true,
      logLevel: "off",
    })

    try {
      const spawn = props.spawn ?? spawnPty
      const child = spawn(props.command, props.args, {
        name: "xterm-256color",
        cols,
        rows,
        cwd: props.cwd,
        env: env(),
      })
      proc = child
      disposers.push(
        child.onData((data) => {
          term?.write(data, schedule)
        }),
      )
      disposers.push(
        child.onExit((event) => {
          setExited(event.exitCode)
          props.onExit?.(event.exitCode)
          stop(false)
          schedule()
        }),
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setExited(1)
    }
    schedule()
  }

  function measure() {
    if (!box) return
    const cols = Math.max(20, Math.floor(box.width))
    const rows = Math.max(5, Math.floor(box.height))
    const current = size()
    if (cols === current.cols && rows === current.rows) return
    setSize({ cols, rows })
    term?.resize(cols, rows)
    proc?.resize(cols, rows)
    schedule()
  }

  onMount(() => {
    measure()
    start()

    const off = keymap.intercept(
      "key",
      ({ event, consume }) => {
        if (event.eventType === "release") return
        // A dialog is a modal layer above the embedded terminal: let its
        // bindings and text inputs own the keyboard while it is open.
        if (dialog.stack.length > 0) return
        if (detachKey(event)) {
          consume({ preventDefault: true, stopPropagation: true })
          props.onDetach?.()
          return
        }
        if (reserved(event)) return
        if (exited() !== undefined) {
          if (event.name !== "return") return
          consume({ preventDefault: true, stopPropagation: true })
          start()
          return
        }
        if (!proc) return
        consume({ preventDefault: true, stopPropagation: true })
        proc.write(event.sequence)
      },
      { priority: 100 },
    )
    onCleanup(off)
  })

  usePaste((event) => {
    if (!proc || dialog.stack.length > 0) return
    const text = Buffer.from(event.bytes).toString("utf8")
    proc.write(term?.modes.bracketedPasteMode ? `\x1b[200~${text}\x1b[201~` : text)
  })

  onCleanup(() => {
    if (timer) clearTimeout(timer)
    stop(true)
    term?.dispose()
    term = undefined
  })

  function onMouse(event: MouseEvent) {
    if (event.type === "down") pressed = event.button === 0 || event.button === 1 || event.button === 2
    if (event.type === "up" || event.type === "drag-end") pressed = false
    // A raw motion report with no button is hover, even if the parser labels it
    // "drag". Forwarding it makes lazygit repaint (and occasionally activate a
    // panel) once per pixel.
    if ((event.type === "move" || event.type === "drag") && !pressed) return
    // Clear only on release: clearing on every hover event causes a render for
    // every pixel the pointer crosses.
    if (event.type === "up" && renderer.getSelection()) renderer.clearSelection()
    if (!proc || !term) return
    if (props.wheelKeys && event.type === "scroll") {
      const direction = event.scroll?.direction
      if (direction === "up" || direction === "down") {
        event.preventDefault()
        event.stopPropagation()
        proc.write(direction === "up" ? "\x1b[A" : "\x1b[B")
        return
      }
    }
    const sequence = mouseSequence(event, box?.screenX ?? 0, box?.screenY ?? 0, term.modes.mouseTrackingMode)
    if (!sequence) return
    event.preventDefault()
    event.stopPropagation()
    proc.write(sequence)

    if (event.type !== "up" || !props.clickKey) return
    const x = Math.floor(event.x - (box?.screenX ?? 0))
    const y = Math.floor(event.y - (box?.screenY ?? 0))
    const { cols, rows } = size()
    if (x < 0 || y < 0 || x >= cols || y >= rows) return

    const buffer = term.buffer.active
    const top = buffer.viewportY
    const line = (offset: number) => buffer.getLine(top + y + offset)?.translateToString(true) ?? ""
    const key = props.clickKey({ line: line(0), above: line(-1), below: line(1), x })
    if (!key) return
    // Let the child process the focus click before the shortcut. Without the
    // gap a lone ESC (Cancel) can be glued to the mouse sequence.
    const child = proc
    setTimeout(() => {
      if (proc === child) child.write(key)
    }, 120)
  }

  return (
    <box
      ref={(value) => {
        box = value
      }}
      flexDirection="column"
      flexGrow={1}
      minHeight={0}
      backgroundColor={theme.background}
      onSizeChange={measure}
      onMouse={onMouse}
    >
      <For each={rows()}>
        {(index) => <TerminalLine content={() => styled()[index] ?? BLANK} fg={theme.text} />}
      </For>

      <Show when={error()}>
        {(message) => (
          <box position="absolute" top={0} left={0} right={0} backgroundColor={theme.backgroundPanel} paddingLeft={1}>
            <text fg={theme.error}>{t("external.failed")}: {message()}</text>
          </box>
        )}
      </Show>

      <Show when={exited() !== undefined}>
        <box
          position="absolute"
          bottom={0}
          left={0}
          right={0}
          backgroundColor={theme.backgroundPanel}
          paddingLeft={1}
        >
          <text fg={theme.textMuted}>
            {t("external.terminated")} · {t("external.restart")}
          </text>
        </box>
      </Show>
    </box>
  )
}
