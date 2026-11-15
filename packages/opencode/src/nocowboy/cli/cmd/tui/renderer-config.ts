/**
 * Renderer configuration for the TUI: frame pacing, mouse, keyboard protocol and
 * the fallback geometry for terminals that do not answer size queries.
 *
 * Kept out of app.tsx so the app module stays components and providers.
 */
import { Flag } from "@nocowboy/core/flag/flag"
import type { CliRendererConfig } from "@opentui/core"
import { TuiConfig } from "@tui/config/tui"
import * as Clipboard from "@tui/util/clipboard"
import { kitty } from "@tui/util/terminal"

export function rendererConfig(_config: TuiConfig.Resolved): CliRendererConfig {
  const mouseEnabled = !Flag.NOCOWBOY_DISABLE_MOUSE && (_config.mouse ?? true)
  const keyboard = kitty()

  return {
    externalOutputMode: "passthrough",
    targetFps: 60,
    gatherStats: false,
    exitOnCtrlC: false,
    ...(keyboard ? { useKittyKeyboard: {} } : {}),
    autoFocus: false,
    openConsoleOnError: false,
    useMouse: mouseEnabled,
    // Fallback dimensions when terminal queries (ESC[14t]) don't receive
    // responses from piped/non-interactive terminals.
    width: process.stdout.columns || 80,
    height: process.stdout.rows || 24,
    consoleOptions: {
      keyBindings: [{ name: "y", ctrl: true, action: "copy-selection" }],
      onCopySelection: (text) => {
        Clipboard.copy(text).catch((error) => {
          console.error(`Failed to copy console selection to clipboard: ${error}`)
        })
      },
    },
  }
}
