/**
 * The reactive context the extracted view blocks read.
 *
 * `Prompt` owns the state and passes one object down: the blocks stay
 * presentational and never reach into a store they do not receive. Every entry
 * is a getter or an accessor, so a Solid signal is read when the row renders
 * instead of being captured when this object is created.
 */

import type { Accessor } from "solid-js"
import type { SetStoreFunction } from "solid-js/store"
import type { BoxRenderable, PasteEvent, RGBA, TextareaRenderable } from "@opentui/core"
import type { WorkspaceStatus } from "@/nocowboy/cli/cmd/tui/component/workspace-label"
import type { PromptStoreState } from "./store"
import type { PromptProps } from "./props"

type Theme = ReturnType<typeof import("@tui/context/theme").useTheme>
type Palette = ReturnType<typeof import("@tui/context/command-palette").useCommandPalette>
type Dialog = ReturnType<typeof import("@tui/ui/dialog").useDialog>
type Local = ReturnType<typeof import("@tui/context/local").useLocal>
type KV = ReturnType<typeof import("@tui/context/kv").useKV>
type EditorState = ReturnType<ReturnType<typeof import("@tui/context/editor").useEditorContext>["labelState"]>
type Sync = ReturnType<typeof import("@tui/context/sync").useSync>
type SessionStatus = NonNullable<Sync["data"]["session_status"]>[string] | { readonly type: "idle" }
type Translate = typeof import("@tui/context/i18n").t
type SpinnerDef = {
  frames: ReturnType<typeof import("@tui/ui/spinner").createFrames>
  color: ReturnType<typeof import("@tui/ui/spinner").createColors>
}

export type WorkspaceLabel =
  | { type: "new"; workspaceType: string }
  | { type: "existing"; workspaceType: string; workspaceName: string; status?: WorkspaceStatus }

export type Usage = { context: string }

export type PromptUi = {
  props: PromptProps
  store: PromptStoreState
  setStore: SetStoreFunction<PromptStoreState>
  theme: Theme["theme"]
  syntax: Theme["syntax"]
  command: Palette
  dialog: Dialog
  local: Local
  kv: KV
  /**
   * The textarea is assigned by the ref callback of this same tree, so the
   * blocks read it through an accessor instead of a snapshot.
   */
  input: () => TextareaRenderable | undefined
  bindInput: (value: TextareaRenderable) => void
  onContentChange: (value: string) => void
  onCursorChange: () => void
  onSubmit: () => void
  handlePaste: (event: PasteEvent) => Promise<void>
  leader: Accessor<boolean>
  placeholderText: Accessor<string | undefined>
  displayAgent: Accessor<{ displayName?: string; name?: string } | undefined>
  currentProviderLabel: Accessor<string>
  highlight: Accessor<RGBA>
  agentMetaAlpha: Accessor<number>
  modelMetaAlpha: Accessor<number>
  variantMetaAlpha: Accessor<number>
  showVariant: Accessor<boolean>
  hasRightContent: Accessor<boolean>
  working: Accessor<boolean>
  spinnerDef: Accessor<SpinnerDef>
  runStatus: Accessor<string>
  systemEsc: Accessor<string>
  editorContextLabelState: Accessor<EditorState>
  editorFileLabelDisplay: Accessor<string | undefined>
  usage: Accessor<Usage | undefined>
  agentShortcut: Accessor<string | undefined>
  paletteShortcut: Accessor<string | undefined>
  workspaceCreating: Accessor<boolean>
  workspaceCreatingDots: Accessor<number>
  workspaceLabel: Accessor<WorkspaceLabel | undefined>
  warpNotice: Accessor<string | undefined>
  systemRow: () => BoxRenderable | undefined
  setSystemRow: (value: BoxRenderable) => void
  setSystemRowWidth: (value: number) => void
  systemLabel: Accessor<string>
  systemTextWidth: Accessor<number>
  status: Accessor<SessionStatus>
  hasStall: Accessor<boolean>
  fadeColor: (color: RGBA, alpha: number) => RGBA
  t: Translate
  Locale: { truncate: (text: string, width: number) => string; titlecase: (text: string) => string }
  formatDuration: (ms: number) => string
}
