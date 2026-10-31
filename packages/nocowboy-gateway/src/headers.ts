import { NOCOWBOY_DEFAULT_EDITOR_NAME } from "./api/constants"

export function buildHeaders(): Record<string, string> { return {} }
export function getEditorNameHeader(): string { return NOCOWBOY_DEFAULT_EDITOR_NAME }
export function getFeatureHeader(): string { return "" }
export function getDefaultHeaders(): Record<string, string> { return {} }
export function getUserAgent(): string { return "nocowboy" }
