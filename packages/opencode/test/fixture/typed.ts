/**
 * Typed test values whose shape the test itself guarantees.
 *
 * A fixture that only fills the fields a test reads cannot satisfy a generated
 * schema, and the old `as unknown as` casts hid that gap from every check. One
 * generic boundary — `asTestValue<Expected>(literal)` — keeps the literal at
 * the call site and the gap named once, instead of a double assertion per file.
 */
export function asTestValue<T>(value: unknown): T {
  return value as T
}
