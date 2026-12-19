/**
 * Scalar validation helpers for P2 local StackPack fields.
 *
 * Kept beside the compiler so `compileLocalStackPack` stays below its
 * complexity budget; invalid values are refused through the caller's `fail`.
 */

import { STACK_PRIORITIES, type StackKind, type StackPriority } from "./types"

export function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== ""
}

export function nonEmptyArray(value: unknown): value is unknown[] {
  return Array.isArray(value) && value.length > 0
}

export function localPriority(
  value: unknown,
  id: string,
  fail: (id: string, message: string) => never,
): StackPriority {
  const priority: StackPriority = value === undefined ? "P2" : (value as StackPriority)
  if (!(STACK_PRIORITIES as readonly string[]).includes(priority)) {
    fail(id, `invalid priority: ${String(value)}`)
  }
  if (priority !== "P2") fail(id, "a local pack must declare priority P2")
  return priority
}

export function localKind(
  value: unknown,
  id: string,
  fail: (id: string, message: string) => never,
): StackKind {
  const kind: StackKind = value === undefined ? "framework" : (value as StackKind)
  if (!["framework", "library", "runtime"].includes(kind)) {
    fail(id, `invalid kind: ${String(value)}`)
  }
  return kind
}
