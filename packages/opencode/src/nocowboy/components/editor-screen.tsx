/**
 * Editor screen — one file, three views.
 *
 * `view` reads the file (markdown rendered, everything else numbered text),
 * `diff` shows the working-tree change, and `edit` writes the file back. The
 * latest file and its mode are owned by `WorkbenchProvider`, so switching to
 * Chat and back re-renders the same file and restores the scroll offset.
 *
 * A roadmap ticket opens here too: the origin bar carries its status/agent/
 * dates, a missing ticket offers the create action, and the external editor
 * stays the escape hatch for a real `$EDITOR`.
 */
import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js"
import { TextAttributes, type TextareaRenderable } from "@opentui/core"
import { useKeyboard, useRenderer } from "@opentui/solid"
import type { TuiThemeCurrent } from "@nocowboy/plugin/tui"
import path from "node:path"
import { useSDK } from "@tui/context/sdk"
import { useProject } from "@tui/context/project"
import { useTheme } from "@tui/context/theme"
import { t } from "@tui/context/i18n"
import { useDialog } from "@tui/ui/dialog"
import { useToast } from "@tui/ui/toast"
import { Process } from "@/util/process"
import { LANGUAGE_EXTENSIONS } from "@/lsp/language"
import { icons } from "@/nocowboy/icons"
import { useScreen } from "@/nocowboy/components/nocowboy-bars"
import { useWorkbench, type FileMode } from "@/nocowboy/components/workbench"
import {
  createTicketFile,
  formatTicketDate,
  isSafeTicketID,
  ticketMeta,
} from "@/nocowboy/plugins/roadmap-ticket"

/** Rendering tens of thousands of rows would freeze the event loop. */
const MAX_LINES = 5_000

function filetype(input?: string): string {
  if (!input) return "none"
  const language = LANGUAGE_EXTENSIONS[path.extname(input)]
  if (!language) return "none"
  if (["typescriptreact", "javascriptreact", "javascript"].includes(language)) return "typescript"
  return language
}

function statusLabel(status: string | undefined): string {
  switch (status) {
    case "planned":
      return t("roadmap.queued")
    case "in_progress":
      return t("roadmap.inProgress")
    case "in_review":
      return t("roadmap.inReview")
    case "merged":
      return t("roadmap.merged")
    case "done":
      return t("roadmap.completed")
    case "blocked":
      return t("roadmap.blocked")
    case "abandoned":
    case "removed":
    case "cancelled":
      return t("roadmap.ticketArchived")
    default:
      return status ?? t("roadmap.ticketUnknownStatus")
  }
}

function statusColor(status: string | undefined, theme: TuiThemeCurrent) {
  if (status === "done") return theme.success
  if (status === "in_review") return theme.info
  if (status === "merged") return theme.accent
  if (status === "in_progress") return theme.warning
  if (status === "blocked") return theme.error
  return theme.textMuted
}

/** A click target with a resting, hover and selected state. */
function ToolButton(props: {
  label: string
  onClick: () => void
  disabled?: boolean
  active?: boolean
}) {
  const { theme } = useTheme()
  const renderer = useRenderer()
  const [hover, setHover] = createSignal(false)
  const highlighted = () => !props.disabled && (props.active || hover())
  return (
    <box
      flexShrink={0}
      paddingLeft={1}
      paddingRight={1}
      backgroundColor={props.disabled ? undefined : highlighted() ? theme.primary : theme.backgroundElement}
      onMouseOver={() => setHover(true)}
      onMouseOut={() => setHover(false)}
      onMouseDown={(event: { preventDefault?: () => void; stopPropagation?: () => void }) => {
        event?.preventDefault?.()
        event?.stopPropagation?.()
      }}
      onMouseUp={(event: { preventDefault?: () => void; stopPropagation?: () => void }) => {
        event?.preventDefault?.()
        event?.stopPropagation?.()
        renderer.clearSelection()
        if (!props.disabled) props.onClick()
      }}
    >
      <text
        wrapMode="none"
        fg={props.disabled ? theme.textMuted : highlighted() ? theme.selectedListItemText : theme.text}
      >
        {props.label}
      </text>
    </box>
  )
}

export function EditorScreen() {
  const { theme, syntax } = useTheme()
  const screen = useScreen()
  const workbench = useWorkbench()
  const sdk = useSDK()
  const project = useProject()
  const toast = useToast()
  const dialog = useDialog()
  const renderer = useRenderer()

  const [saving, setSaving] = createSignal(false)
  const [creating, setCreating] = createSignal(false)

  let scroll: { scrollTop?: number; scrollTo?: (top: number) => void } | undefined
  let area: TextareaRenderable | undefined

  const lines = createMemo(() => {
    const file = workbench.file()
    if (!file || file.type !== "text") return [] as string[]
    return file.content.split("\n").slice(0, MAX_LINES)
  })
  const gutter = createMemo(() => String(Math.max(lines().length, 1)).length)
  const numbered = createMemo(() =>
    lines()
      .map((line, index) => `${String(index + 1).padStart(gutter())}  ${line}`)
      .join("\n"),
  )
  const truncated = createMemo(() => {
    const file = workbench.file()
    return file !== undefined && file.lines > MAX_LINES
  })
  const isMarkdown = createMemo(() => /\.(md|mdx)$/i.test(workbench.path() ?? ""))
  const binary = createMemo(() => workbench.file()?.type === "binary")
  const missingTicket = createMemo(() => workbench.file()?.origin?.missing === true)
  const emptyTicket = createMemo(() => {
    const file = workbench.file()
    return (
      file !== undefined &&
      file.type === "text" &&
      file.origin?.kind === "ticket" &&
      file.origin.missing !== true &&
      file.content.trim().length === 0
    )
  })
  const editable = createMemo(() => workbench.file()?.type === "text" && !missingTicket())
  const hasDiff = createMemo(() => Boolean(workbench.file()?.diff?.trim()))

  onCleanup(() => workbench.setScrollTop(scroll?.scrollTop ?? 0))

  // A scrollTo issued before the content is laid out is clamped back to zero,
  // so retry briefly until the scrollbox actually reports the target offset.
  createEffect(() => {
    const file = workbench.file()
    const top = workbench.scrollTop()
    if (!file || top <= 0) return
    let attempts = 0
    const timer = setInterval(() => {
      if (!scroll) return
      if (scroll.scrollTop !== undefined && Math.abs(scroll.scrollTop - top) <= 1) {
        clearInterval(timer)
        return
      }
      scroll.scrollTo?.(top)
      if (++attempts >= 50) clearInterval(timer)
    }, 10)
    onCleanup(() => clearInterval(timer))
  })

  // Focus follows the textarea, not the screen: the prompt owns no keystrokes
  // while the Editor is open.
  createEffect(() => {
    if (workbench.mode() !== "edit") return
    if (!workbench.file()) return
    const timer = setTimeout(() => area?.focus(), 0)
    onCleanup(() => clearTimeout(timer))
  })

  async function save() {
    const file = workbench.file()
    if (!file || workbench.mode() !== "edit" || !workbench.dirty() || saving()) return
    setSaving(true)
    const result = await sdk.client.file
      .write({
        directory: project.instance.directory(),
        path: file.path,
        content: workbench.draft() ?? file.content,
      })
      .catch((cause: unknown) => ({ error: cause }))
    setSaving(false)
    if ((result as { error?: unknown }).error) {
      toast.show({ variant: "error", title: t("editor.title"), message: t("editor.saveFailed") })
      return
    }
    toast.show({ variant: "success", title: t("editor.title"), message: t("editor.saved") })
    await workbench.reload()
  }

  async function createTicket() {
    const file = workbench.file()
    const origin = file?.origin
    if (!file || !origin || origin.kind !== "ticket" || creating()) return
    if (!isSafeTicketID(origin.id)) {
      toast.show({ variant: "error", title: t("roadmap.title"), message: t("roadmap.ticketInvalidID") })
      return
    }
    const root = project.instance.directory()
    setCreating(true)
    const meta = ticketMeta(root, origin.id)
    const result = await createTicketFile(root, origin.id, {
      title: meta.title ?? origin.title,
      status: meta.status ?? origin.status,
    })
    setCreating(false)
    if (!result.ok) {
      toast.show({
        variant: "error",
        title: t("roadmap.title"),
        message: `${t("roadmap.ticketCreateFailed")}: ${result.error}`,
      })
      return
    }
    toast.show({ variant: "success", title: t("roadmap.title"), message: t("roadmap.ticketCreatedToast") })
    await workbench.openFile(file.path, { mode: "view", origin: { ...origin, missing: false } })
  }

  // The external editor edits the real file, then the Editor re-reads it.
  async function external() {
    const file = workbench.file()
    if (!file) return
    const editor = process.env["VISUAL"] || process.env["EDITOR"]
    if (!editor) {
      toast.show({ variant: "error", title: t("roadmap.title"), message: t("roadmap.ticketNoEditor") })
      return
    }
    const absolute = path.join(project.instance.directory(), file.path)
    renderer.suspend()
    renderer.currentRenderBuffer.clear()
    try {
      const parts = editor.split(" ")
      const proc = Process.spawn([...parts, absolute], {
        stdin: "inherit",
        stdout: "inherit",
        stderr: "inherit",
        shell: process.platform === "win32",
      })
      await proc.exited
    } catch (error) {
      toast.show({
        variant: "error",
        title: t("roadmap.title"),
        message: `${t("roadmap.ticketEditFailed")}: ${error instanceof Error ? error.message : String(error)}`,
      })
    } finally {
      renderer.currentRenderBuffer.clear()
      renderer.resume()
      renderer.requestRender()
    }
    await workbench.reload()
  }

  function switchMode(mode: FileMode) {
    void workbench.setMode(mode)
  }

  // Keyboard is secondary: mode keys never fire while typing, and an open
  // dialog owns its own keys.
  useKeyboard((event) => {
    if (dialog.stack.length > 0) return
    const file = workbench.file()
    if (!file) return
    if (event.name === "s" && event.ctrl) {
      event.preventDefault?.()
      void save()
      return
    }
    if (workbench.mode() === "edit") return
    if (event.name === "e") {
      event.preventDefault?.()
      void external()
      return
    }
    if (event.name !== "1" && event.name !== "2" && event.name !== "3") return
    event.preventDefault?.()
    if (event.name === "1") switchMode("view")
    if (event.name === "2") switchMode("diff")
    if (event.name === "3") switchMode("edit")
  })

  const status = createMemo(() => workbench.file()?.origin?.status)

  return (
    <box flexDirection="column" flexGrow={1} minHeight={0} paddingLeft={1} paddingRight={1}>
      <box flexDirection="row" justifyContent="space-between" alignItems="center" flexShrink={0}>
        <text fg={theme.text} attributes={TextAttributes.BOLD} wrapMode="none">
          {t("editor.title")}
        </text>
        <box flexDirection="row" gap={2} alignItems="center" flexShrink={0}>
          <Show when={workbench.file()}>
            <text fg={theme.textMuted} wrapMode="none">
              {t("editor.lines", { count: workbench.file()!.lines })}
            </text>
          </Show>
          <text
            fg={theme.accent}
            wrapMode="none"
            onMouseDown={(event: { preventDefault?: () => void }) => {
              event?.preventDefault?.()
              screen.setScreen("chat")
            }}
          >
            [{`${"←"} ${t("editor.backToChat")}`}]
          </text>
        </box>
      </box>

      <Show when={workbench.path()}>
        <text fg={theme.textMuted} wrapMode="none" flexShrink={0}>
          {workbench.path()}
        </text>
      </Show>

      {/* Ticket metadata: one wrapped line, always visible above the body. */}
      <Show when={workbench.file()?.origin}>
        <box backgroundColor={theme.backgroundElement} paddingLeft={1} paddingRight={1} flexShrink={0}>
          <text wrapMode="word">
            <span style={{ fg: theme.textMuted }}>{t("roadmap.ticketStatus")}: </span>
            <span style={{ fg: statusColor(status(), theme) }}>{statusLabel(status())}</span>
            <span style={{ fg: theme.textMuted }}>
              {"  │  "}
              {t("roadmap.ticketAgent")}:{" "}
            </span>
            <span style={{ fg: theme.text }}>{workbench.file()!.origin!.agent ?? "—"}</span>
            <span style={{ fg: theme.textMuted }}>
              {"  │  "}
              {t("roadmap.ticketCreated")}:{" "}
            </span>
            <span style={{ fg: theme.text }}>
              {formatTicketDate(workbench.file()!.origin!.created) ?? "—"}
            </span>
            <span style={{ fg: theme.textMuted }}>
              {"  │  "}
              {t("roadmap.ticketChanged")}:{" "}
            </span>
            <span style={{ fg: theme.text }}>
              {formatTicketDate(workbench.file()!.origin!.updated) ?? "—"}
            </span>
          </text>
        </box>
      </Show>

      {/* Mode toolbar — mouse-first; every control has a resting state. */}
      <Show when={workbench.file()}>
        <box flexDirection="row" gap={1} alignItems="center" flexShrink={0} paddingTop={1}>
          <ToolButton
            label={`[${t("editor.view")}]`}
            active={workbench.mode() === "view"}
            onClick={() => switchMode("view")}
          />
          <ToolButton
            label={`[${t("editor.diff")}]`}
            active={workbench.mode() === "diff"}
            disabled={!hasDiff()}
            onClick={() => switchMode("diff")}
          />
          <ToolButton
            label={`[${t("editor.edit")}]`}
            active={workbench.mode() === "edit"}
            disabled={!editable()}
            onClick={() => switchMode("edit")}
          />
          <Show when={workbench.mode() === "edit"}>
            <ToolButton
              label={`[${t("editor.save")}]`}
              disabled={!workbench.dirty() || saving()}
              onClick={() => void save()}
            />
            <Show when={workbench.dirty()}>
              <text fg={theme.warning} wrapMode="none">
                {t("editor.dirty")}
              </text>
            </Show>
          </Show>
          <Show when={workbench.file()?.diffMissing && workbench.mode() === "view"}>
            <text fg={theme.textMuted} wrapMode="none">
              {t("editor.diffUnavailable")}
            </text>
          </Show>
        </box>
      </Show>

      <Show when={workbench.loading()}>
        <text fg={theme.textMuted}>{t("editor.loading")}</text>
      </Show>

      <Show when={!workbench.loading() && workbench.error()}>
        <text fg={theme.error} wrapMode="word">
          {t("editor.fileNotFound")}: {workbench.error()}
        </text>
      </Show>

      <Show when={!workbench.loading() && !workbench.error() && !workbench.path()}>
        <text fg={theme.textMuted}>{t("editor.noFile")}</text>
      </Show>

      {/* A roadmap ticket with no file on disk: offer the canonical create. */}
      <Show when={!workbench.loading() && !workbench.error() && missingTicket()}>
        <box flexDirection="column" alignItems="center" justifyContent="center" flexGrow={1} gap={1}>
          <text fg={theme.error} attributes={TextAttributes.BOLD}>
            {icons.warning} {t("roadmap.ticketNotFound")}
          </text>
          <text fg={theme.textMuted} wrapMode="word">
            {t("roadmap.ticketExpectedPath", { path: workbench.path() ?? "" })}
          </text>
          <Show
            when={isSafeTicketID(workbench.file()?.origin?.id ?? "")}
            fallback={<text fg={theme.textMuted}>{t("roadmap.ticketInvalidID")}</text>}
          >
            <ToolButton
              label={`[${t("roadmap.ticketCreate")}]`}
              disabled={creating()}
              onClick={() => void createTicket()}
            />
          </Show>
        </box>
      </Show>

      {/* An existing but empty ticket needs the editor, not a create. */}
      <Show
        when={
          !workbench.loading() &&
          !workbench.error() &&
          !missingTicket() &&
          emptyTicket() &&
          workbench.mode() !== "edit"
        }
      >
        <box flexDirection="column" alignItems="center" justifyContent="center" flexGrow={1} gap={1}>
          <text fg={theme.textMuted} attributes={TextAttributes.BOLD}>
            {icons.info} {t("roadmap.ticketEmpty")}
          </text>
          <ToolButton label={`[${t("roadmap.ticketEditEmpty")}]`} onClick={() => switchMode("edit")} />
        </box>
      </Show>

      <Show when={!workbench.loading() && !workbench.error() && !missingTicket() && binary()}>
        <text fg={theme.textMuted} wrapMode="word">
          {t("editor.binaryFile")}
        </text>
      </Show>

      <Show
        when={
          !workbench.loading() &&
          !workbench.error() &&
          !missingTicket() &&
          (!emptyTicket() || workbench.mode() === "edit") &&
          workbench.file()?.type === "text"
        }
      >
        {/* view — markdown renders, other files keep the numbered text. */}
        <Show when={workbench.mode() === "view"}>
          <Show
            when={isMarkdown()}
            fallback={
              <>
                <scrollbox
                  ref={(ref: typeof scroll) => {
                    if (ref) scroll = ref
                  }}
                  flexGrow={1}
                  minHeight={0}
                  paddingRight={1}
                >
                  <text fg={theme.text} wrapMode="none" selectable>
                    {numbered()}
                  </text>
                </scrollbox>
                <Show when={truncated()}>
                  <text fg={theme.textMuted} flexShrink={0}>
                    {t("editor.truncated", { count: MAX_LINES })}
                  </text>
                </Show>
              </>
            }
          >
            <scrollbox
              ref={(ref: typeof scroll) => {
                if (ref) scroll = ref
              }}
              flexGrow={1}
              minHeight={0}
              paddingRight={1}
              scrollY={true}
              scrollbarOptions={{
                visible: true,
                showArrows: false,
                trackOptions: {
                  backgroundColor: theme.backgroundElement,
                  foregroundColor: theme.primary,
                },
              }}
            >
              <markdown
                syntaxStyle={syntax()}
                streaming={false}
                internalBlockMode="top-level"
                content={workbench.file()!.content}
                tableOptions={{ style: "grid" }}
                conceal={true}
                fg={theme.markdownText}
                bg={theme.background}
              />
            </scrollbox>
          </Show>
        </Show>

        {/* diff — the opentui diff renderable, same theme wiring as the chat. */}
        <Show when={workbench.mode() === "diff" && hasDiff()}>
          <scrollbox
            ref={(ref: typeof scroll) => {
              if (ref) scroll = ref
            }}
            flexGrow={1}
            minHeight={0}
            paddingRight={1}
          >
            <diff
              diff={workbench.file()!.diff ?? ""}
              view="unified"
              filetype={filetype(workbench.path())}
              syntaxStyle={syntax()}
              showLineNumbers={true}
              width="100%"
              fg={theme.text}
              addedBg={theme.diffAddedBg}
              removedBg={theme.diffRemovedBg}
              contextBg={theme.diffContextBg}
              addedSignColor={theme.diffHighlightAdded}
              removedSignColor={theme.diffHighlightRemoved}
              lineNumberFg={theme.diffLineNumber}
              lineNumberBg={theme.diffContextBg}
              addedLineNumberBg={theme.diffAddedLineNumberBg}
              removedLineNumberBg={theme.diffRemovedLineNumberBg}
            />
          </scrollbox>
        </Show>

        {/* edit — a real textarea; `[Сохранить]` writes through file.write. */}
        <Show when={workbench.mode() === "edit"}>
          <box flexGrow={1} minHeight={0}>
            <textarea
              ref={(value: TextareaRenderable) => {
                area = value
                value.focus()
              }}
              initialValue={workbench.draft() ?? workbench.file()!.content}
              onContentChange={() => workbench.setDraft(area?.plainText ?? "")}
              focused
              backgroundColor={theme.background}
              textColor={theme.text}
              focusedTextColor={theme.text}
              focusedBackgroundColor={theme.background}
              cursorColor={theme.primary}
              flexGrow={1}
            />
          </box>
        </Show>
      </Show>
    </box>
  )
}
