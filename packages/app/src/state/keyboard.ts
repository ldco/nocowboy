/**
 * Virtual-keyboard and safe-area geometry for the mobile composer.
 *
 * The decision making is pure: `keyboardInset` and `resolveInputHeight` take
 * numbers and return numbers, so they are tested without a browser.
 * `watchKeyboard` is the thin binding that writes the result to the one CSS
 * variable consumed by `index.css`.
 */

/** The composer field never grows past this; beyond it the textarea scrolls. */
export const COMPOSER_INPUT_MAX_PX = 176
export const COMPOSER_INPUT_MIN_PX = 72

export const KEYBOARD_INSET_VAR = "--nb-keyboard-inset"

export type ViewportMetrics = {
  /** `visualViewport.height`: the part not covered by the keyboard. */
  height: number
  /** `visualViewport.offsetTop`: shifts when the page is panned. */
  offsetTop?: number
  /** `window.innerHeight`: the layout viewport. */
  layoutHeight: number
}

/** Pixels of the layout viewport hidden by the on-screen keyboard. */
export function keyboardInset(metrics: ViewportMetrics): number {
  const visibleBottom = metrics.height + (metrics.offsetTop ?? 0)
  const inset = metrics.layoutHeight - visibleBottom
  return inset > 0 ? Math.round(inset) : 0
}

export type InputHeight = { height: number; scrolls: boolean }

/**
 * Height for a textarea that auto-grows to `max` and then scrolls.
 * `scrollHeight` is the measured content height; callers set `height: auto`
 * first so the measurement is not constrained by the previous height.
 */
export function resolveInputHeight(
  scrollHeight: number,
  options: { min?: number; max?: number } = {},
): InputHeight {
  const min = options.min ?? COMPOSER_INPUT_MIN_PX
  const max = options.max ?? COMPOSER_INPUT_MAX_PX
  const height = Math.max(min, Math.min(max, Math.round(scrollHeight)))
  return { height, scrolls: scrollHeight > max + 0.5 }
}

export type KeyboardWindow = {
  innerHeight: number
  visualViewport?: {
    height: number
    offsetTop: number
    addEventListener(type: "resize" | "scroll", listener: () => void): void
    removeEventListener(type: "resize" | "scroll", listener: () => void): void
  } | null
  addEventListener(type: "resize", listener: () => void): void
  removeEventListener(type: "resize", listener: () => void): void
}

/**
 * Keeps `--nb-keyboard-inset` in sync with the visual viewport. iOS shrinks
 * `visualViewport`, not `innerHeight`; Android with
 * `interactive-widget=resizes-content` shrinks both, and the inset is 0.
 */
export function watchKeyboard(
  win: KeyboardWindow,
  apply: (name: string, value: string) => void,
): () => void {
  const update = () => {
    const viewport = win.visualViewport
    const inset = keyboardInset({
      height: viewport?.height ?? win.innerHeight,
      offsetTop: viewport?.offsetTop ?? 0,
      layoutHeight: win.innerHeight,
    })
    apply(KEYBOARD_INSET_VAR, `${inset}px`)
  }

  const viewport = win.visualViewport
  viewport?.addEventListener("resize", update)
  viewport?.addEventListener("scroll", update)
  win.addEventListener("resize", update)
  update()

  return () => {
    viewport?.removeEventListener("resize", update)
    viewport?.removeEventListener("scroll", update)
    win.removeEventListener("resize", update)
  }
}
