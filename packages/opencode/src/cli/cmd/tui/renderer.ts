/**
 * Renderer seam for the TUI.
 *
 * `tui()` no longer constructs a `CliRenderer` itself. It accepts a factory and
 * defaults to the production one, so a headless test can inject an in-memory
 * renderer from `@opentui/core/testing` while the application tree, providers
 * and lifecycle stay exactly the same. Production and tests enter through this
 * one interface.
 */
import { createCliRenderer, type CliRenderer, type CliRendererConfig } from "@opentui/core"

export type TuiRendererFactory = (config: CliRendererConfig) => Promise<CliRenderer>

/**
 * Production factory: the real terminal renderer.
 */
export const createTuiRenderer: TuiRendererFactory = (config) => createCliRenderer(config)
