/**
 * SolidJS i18n контекст для TUI.
 * Читает lang из TuiConfig и предоставляет t(key) функцию.
 *
 * Besides the hook, a module-level `t` is exported so any component can translate
 * a literal without threading a hook through every file. It reads a signal, so
 * JSX expressions re-render when the language changes.
 */
import { createContext, useContext, createSignal, createEffect, type ParentProps, type Accessor } from "solid-js"
import { I18n, translatePhrase } from "./i18n-catalog"

export type T = (key: I18n.Key, params?: Record<string, string | number>) => string

const I18nContext = createContext<T>()

const [currentLang, setCurrentLang] = createSignal("en")

/** Translate a key with the current language. Reactive: reads a signal. */
export const t: T = (key, params) => {
  const strings = I18n.getStrings(currentLang())
  // A missing translation is a bug, not a reason to render a raw machine key
  // or fall back to English unnoticed: show it loudly so tests and users see it.
  const raw = strings[key] ?? `[MISSING: ${key}]`
  if (!params) return raw
  // {name} placeholders so hints can keep their wording in both languages
  return raw.replace(/\{(\w+)\}/g, (_, name: string) => (params[name] !== undefined ? String(params[name]) : `{${name}}`))
}

/**
 * Translate a key that arrived as data — `questionKey`, `headerKey`,
 * `labelKey`, `descriptionKey` from a question request (a tool or a prompt
 * fixture provides them). The key is untyped string data, so it cannot be
 * checked by the compiler or by the source scan; an unknown or absent key
 * degrades to the server's source text instead of rendering a `[MISSING: …]`
 * marker. Keys we ship ourselves are literals in `src` and are enforced by the
 * coverage detector.
 */
export function tData(key: string | undefined, fallback: string): string {
  if (!key) return fallback
  const strings = I18n.getStrings(currentLang()) as Record<string, string>
  // Own-property check: a tool-supplied key such as "constructor" must fall back,
  // not reach into Object.prototype and render a function.
  if (!Object.prototype.hasOwnProperty.call(strings, key)) return fallback
  return strings[key] ?? fallback
}

/**
 * Translate a phrase that is registered as data (palette title, key-binding
 * description, group, category). Unknown phrases pass through unchanged.
 */
export const p = (text: string): string => translatePhrase(text, currentLang())

/**
 * Test seam: the module-level language signal outlives an unmounted provider,
 * so a render test that mounts a Russian provider leaks into the next file in
 * the same Bun process. Reset it before asserting English copy.
 */
export function resetI18n() {
  setCurrentLang("en")
}

export function I18nProvider(props: ParentProps<{ lang: Accessor<string> }>) {
  createEffect(() => setCurrentLang(props.lang()))
  return <I18nContext.Provider value={t}>{props.children}</I18nContext.Provider>
}

export function useI18n(): T {
  const ctx = useContext(I18nContext)
  if (!ctx) return t // fallback — до провайдера возвращаем ключ
  return ctx
}
