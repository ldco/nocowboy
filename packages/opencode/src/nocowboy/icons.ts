/**
 * Portable icon system with three capability tiers.
 *
 * Why this exists: Private Use Area glyphs (Nerd Font) render as a tofu square
 * or a question mark in every terminal that does not ship the exact patched
 * font. That is the one failure we cannot accept in a TUI, because a broken
 * glyph sits in the middle of the layout and there is no way for the user to
 * recover the meaning.
 *
 * The tiers, from richest to safest:
 *
 * | Tier      | When                                                      |
 * |-----------|-----------------------------------------------------------|
 * | `nerd`    | `auto` on a UTF-8 locale in a capability-reporting terminal |
 * | `unicode` | explicit opt-in when the terminal has no Nerd Font         |
 * | `ascii`   | `auto` everywhere else: dumb/unknown TERM, C/POSIX locale,  |
 * |           | native Windows console without Windows Terminal             |
 *
 * `auto` keeps the historical Nerd Font look on UTF-8 terminals because that is
 * what the interface shipped with; a user whose font lacks a glyph falls back
 * explicitly with `"icons": "unicode"` or `"ascii"`. Font coverage still cannot
 * be probed, so every icon that a stock Nerd Font may miss (newer Font Awesome
 * codepoints such as `\uf386` and `\uf56f`) is drawn with a universal BMP
 * symbol even in the `nerd` tier.
 *
 * Alignment rules:
 * - `ascii` glyphs are plain ASCII and use a fixed three-column shape for
 *   toolbar/navigation icons (`[i]`), so a fallback never reflows a row.
 * - inline indicators stay one column (`+`, `~`, `-`, `v`) because they are
 *   already bracketed by their call site.
 * - `unicode` uses widely shipped BMP symbols, never emoji presentation and
 *   never Private Use Area codepoints.
 *
 * Config: `tui.json` → `"icons": "auto" | "nerd" | "unicode" | "ascii"`.
 * Default: `auto` (safest tier the terminal can actually render).
 */

import { createSignal } from "solid-js"

export type IconTier = "nerd" | "unicode" | "ascii"
export type IconPreference = "auto" | IconTier
export const ICON_PREFERENCES: readonly IconPreference[] = ["auto", "nerd", "unicode", "ascii"]

/**
 * Canonical names. Every tier MUST define every key — that invariant is what
 * makes a fallback total instead of leaving a hole.
 */
export type IconName =
  // Navigation
  | "chat"
  | "api"
  | "git"
  | "db"
  | "files"
  | "edit"
  | "settings"
  | "info"
  | "history"
  | "roadmap"
  | "commands"
  // Status
  | "connected"
  | "disconnected"
  | "score"
  | "branch"
  // Actions
  | "copy"
  | "search"
  | "refresh"
  | "send"
  | "mic"
  | "link"
  | "lock"
  | "trash"
  | "plus"
  | "play"
  | "stop"
  | "attach"
  | "paste"
  | "lockClosed"
  | "lockOpen"
  | "flag"
  | "fileImport"
  | "commit"
  | "bolt"
  | "microphone"
  | "stopSquare"
  | "reset"
  | "submit"
  // Indicators
  | "check"
  | "xmark"
  | "warning"
  | "error"
  | "success"
  | "staged"
  | "unstaged"
  | "clean"
  | "pending"
  // UI
  | "star"
  | "heart"
  | "bell"
  | "clock"
  | "terminal"
  | "code"
  | "user"
  | "users"
  | "globe"
  | "home"
  | "menu"
  | "pin"
  | "download"
  | "upload"
  | "logo"
  | "bullet"
  | "foldOpen"
  | "foldClosed"
  | "pointer"
  | "close"
  | "dot"
  // Agent
  | "agent"
  | "model"
  | "provider"
  | "mode"
  // Arrows
  | "arrowRight"
  | "arrowLeft"
  | "arrowUp"
  | "arrowDown"

export type IconSet = Record<IconName, string>

/**
 * Tier 1 — Nerd Font. Private Use Area codepoints plus two universal BMP
 * symbols (`commit`, `fileImport`) that older Nerd Font builds do not ship.
 * Selected on UTF-8 terminals unless the user overrides `"icons"`.
 */
const NERD: IconSet = {
  chat: "\uf086",
  api: "\uf121",
  git: "\uf126",
  db: "\uf1c0",
  files: "\uf07b",
  edit: "\uf044",
  settings: "\uf013",
  info: "\uf05a",
  history: "\uf1da",
  roadmap: "\uf0ae",
  commands: "\uf120",

  connected: "\uf111",
  disconnected: "\uf10c",
  score: "\uf005",
  branch: "\uf126",

  copy: "\uf0c5",
  search: "\uf002",
  refresh: "\uf021",
  send: "\uf1d8",
  mic: "\uf130",
  link: "\uf0c1",
  lock: "\uf023",
  trash: "\uf014",
  plus: "\uf067",
  play: "\uf04b",
  stop: "\uf0c8",
  attach: "\uf0c6",
  paste: "\uf0ea",
  lockClosed: "\uf023",
  lockOpen: "\uf09c",
  flag: "\uf11e",
  // Newer Font Awesome codepoints are missing from many Nerd Font builds (they
  // rendered as tofu for real users), so these two stay universal even here.
  fileImport: "⇩",
  commit: "●",
  bolt: "\uf0e7",
  microphone: "\uf130",
  stopSquare: "\uf04d",
  reset: "\uf0e2",
  submit: "\uf1d8",

  check: "\uf00c",
  xmark: "\uf00d",
  warning: "\uf071",
  error: "\uf057",
  success: "\uf00c",
  staged: "\uf067",
  unstaged: "\uf068",
  clean: "\uf00c",
  pending: "\uf10c",

  star: "\uf005",
  heart: "\uf004",
  bell: "\uf0f3",
  clock: "\uf017",
  terminal: "\uf120",
  code: "\uf121",
  user: "\uf007",
  users: "\uf0c0",
  globe: "\uf0ac",
  home: "\uf015",
  menu: "\uf0c9",
  pin: "\uf08d",
  download: "\uf019",
  upload: "\uf093",
  logo: "\uf005",
  bullet: "\uf111",
  foldOpen: "\uf078",
  foldClosed: "\uf054",
  pointer: "\uf105",
  close: "\uf00d",
  dot: "\uf111",

  agent: "\uf007",
  model: "\uf1b2",
  provider: "\uf233",
  mode: "\uf0c8",

  arrowRight: "\uf061",
  arrowLeft: "\uf060",
  arrowUp: "\uf062",
  arrowDown: "\uf063",
}

/**
 * Tier 2 — standard Unicode. BMP only, no emoji presentation, no PUA. These are
 * present in virtually every UTF-8 terminal font (DejaVu, Liberation, Noto,
 * SF Mono, Cascadia, JetBrains Mono, Menlo, Consolas).
 */
const UNICODE: IconSet = {
  chat: "▶",
  api: "➤",
  git: "↳",
  db: "▥",
  files: "▤",
  edit: "✎",
  settings: "⚙",
  info: "ℹ",
  history: "↻",
  roadmap: "☰",
  commands: "⟩",

  connected: "●",
  disconnected: "○",
  score: "★",
  branch: "↳",

  copy: "⧉",
  search: "⌕",
  refresh: "↻",
  send: "↵",
  mic: "♫",
  link: "↗",
  lock: "⊠",
  trash: "⌫",
  plus: "+",
  play: "▶",
  stop: "■",
  attach: "⊕",
  paste: "❐",
  lockClosed: "⊠",
  lockOpen: "⊡",
  flag: "⚑",
  fileImport: "⇩",
  commit: "✓",
  bolt: "↯",
  microphone: "♫",
  stopSquare: "■",
  reset: "⟲",
  submit: "▶",

  check: "✓",
  xmark: "✕",
  warning: "⚠",
  error: "⊗",
  success: "✓",
  staged: "✚",
  unstaged: "△",
  clean: "∅",
  pending: "◎",

  star: "★",
  heart: "♥",
  bell: "♢",
  clock: "◷",
  terminal: "⟩",
  code: "⟨",
  user: "◎",
  users: "◎◎",
  globe: "⊙",
  home: "⌂",
  menu: "☰",
  pin: "⊡",
  download: "↓",
  upload: "↑",
  logo: "◆",
  bullet: "•",
  foldOpen: "▼",
  foldClosed: "▶",
  pointer: "›",
  close: "✕",
  dot: "·",

  agent: "●",
  model: "◆",
  provider: "◈",
  mode: "◇",

  arrowRight: "→",
  arrowLeft: "←",
  arrowUp: "↑",
  arrowDown: "↓",
}

/**
 * Tier 3 — plain ASCII. Always renders and never needs a special font. Toolbar
 * and navigation icons use the fixed `[x]` shape so a fallback does not change
 * the width of a row; inline indicators stay one column.
 */
const ASCII: IconSet = {
  chat: "[>]",
  api: "[A]",
  git: "[g]",
  db: "[D]",
  files: "[F]",
  edit: "[E]",
  settings: "[S]",
  info: "[i]",
  history: "[H]",
  roadmap: "[R]",
  commands: "[C]",

  connected: "*",
  disconnected: "o",
  score: "*",
  branch: "[g]",

  copy: "[c]",
  search: "[?]",
  refresh: "[r]",
  send: "-> ",
  mic: "[v]",
  link: "-> ",
  lock: "[L]",
  trash: "[x]",
  plus: "[+]",
  play: "[>]",
  stop: "[#]",
  attach: "[+]",
  paste: "[P]",
  lockClosed: "[L]",
  lockOpen: "[U]",
  flag: "[R]",
  fileImport: "[I]",
  commit: "[C]",
  bolt: "[A]",
  microphone: "[v]",
  stopSquare: "[#]",
  reset: "[X]",
  submit: "[>]",

  check: "v",
  xmark: "x",
  warning: "!",
  error: "x",
  success: "v",
  staged: "+",
  unstaged: "~",
  clean: "-",
  pending: "o",

  star: "*",
  heart: "<3",
  bell: "B",
  clock: "T",
  terminal: "[>]",
  code: "[<]",
  user: "[@]",
  users: "[@]",
  globe: "[O]",
  home: "[~]",
  menu: "[=]",
  pin: "*",
  download: "[v]",
  upload: "[^]",
  logo: "*",
  bullet: "-",
  foldOpen: "v",
  foldClosed: ">",
  pointer: ">",
  close: "x",
  dot: ".",

  agent: "[@]",
  model: "[#]",
  provider: "[$]",
  mode: "[%]",

  arrowRight: "->",
  arrowLeft: "<-",
  arrowUp: "^",
  arrowDown: "v",
}

export const ICON_TIERS: Record<IconTier, IconSet> = {
  nerd: NERD,
  unicode: UNICODE,
  ascii: ASCII,
}

/**
 * Animated "in progress" frames.
 *
 * Every frame is exactly one cell wide in every tier. Braille patterns have
 * neutral East-Asian width, so they cannot desync a captured frame from mouse
 * hit-testing (the failure that made ambiguous glyphs unusable in lists). The
 * unicode tier deliberately uses ASCII frames: a spinner is not worth a
 * tofu box on a font with partial symbol coverage.
 */
export const SPINNER_FRAMES: Record<IconTier, readonly string[]> = {
  nerd: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
  unicode: ["|", "/", "-", "\\"],
  ascii: ["|", "/", "-", "\\"],
}

/** The frame for a monotonically increasing tick, in the active tier. */
export function spinnerFrame(tick: number): string {
  const frames = SPINNER_FRAMES[activeTier()]
  const index = ((tick % frames.length) + frames.length) % frames.length
  return frames[index]!
}

export const iconNames = Object.keys(UNICODE) as IconName[]

/**
 * Does this terminal claim UTF-8 and a real (non-dumb) terminal emulator?
 *
 * This is deliberately conservative. We cannot probe font coverage, so `auto`
 * only decides between `nerd` and `ascii`: UTF-8 terminals keep the historical
 * Nerd Font look, anything uncertain becomes `ascii`, which is always readable.
 * A user whose font lacks a glyph selects `unicode` or `ascii` explicitly.
 */
export function detectIconTier(env: Record<string, string | undefined> = process.env): IconTier {
  const term = (env.TERM ?? "").toLowerCase()
  if (!term || term === "dumb" || term === "unknown") return "ascii"

  const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || ""
  if (!/utf-?8/i.test(locale)) return "ascii"

  // Native Windows consoles (conhost) have an unreliable font/encoding pairing.
  // Windows Terminal / ConEmu / VS Code report themselves and are safe.
  if (
    process.platform === "win32" &&
    !env.WT_SESSION &&
    !env.TERM_PROGRAM &&
    !env.ConEmuANSI
  ) {
    return "ascii"
  }

  return "nerd"
}

/** Resolve a config preference into the tier that will actually be rendered. */
export function resolveIconTier(
  preference: IconPreference | undefined,
  env: Record<string, string | undefined> = process.env,
): IconTier {
  if (preference && preference !== "auto") return preference
  return detectIconTier(env)
}

const [activeTier, setActiveTier] = createSignal<IconTier>(resolveIconTier("auto"))

/** The tier currently in use. Reactive: config hot-reload updates every icon. */
export const iconTier = activeTier

/** Switch the whole UI to an explicit preference (`auto` re-runs detection). */
export function configureIcons(
  preference: IconPreference | undefined,
  env: Record<string, string | undefined> = process.env,
): IconTier {
  const next = resolveIconTier(preference, env)
  setActiveTier(next)
  return next
}

/**
 * Property access goes through the active tier on every read. JSX expressions
 * read inside a reactive scope, so a tier change re-renders the icon without
 * any component subscribing to it explicitly.
 */
export const icons: IconSet = new Proxy({} as IconSet, {
  get(_target, name: string | symbol) {
    if (typeof name !== "string") return undefined
    return ICON_TIERS[activeTier()][name as IconName]
  },
  has(_target, name: string | symbol) {
    return typeof name === "string" && name in UNICODE
  },
  ownKeys() {
    return iconNames
  },
  getOwnPropertyDescriptor(_target, name: string | symbol) {
    if (typeof name !== "string" || !(name in UNICODE)) return undefined
    return { enumerable: true, configurable: true, value: ICON_TIERS[activeTier()][name as IconName] }
  },
})
