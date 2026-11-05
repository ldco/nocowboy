import { describe, expect, test } from "bun:test"
import type { KeyEvent, MouseEvent } from "@opentui/core"
import { detachKey, mouseSequence, reserved, type MouseMode } from "@/nocowboy/terminal/input"

function mouse(over: Partial<MouseEvent> = {}): MouseEvent {
  return {
    type: "down",
    button: 0,
    x: 10,
    y: 5,
    modifiers: { shift: false, alt: false, ctrl: false },
    ...over,
  } as MouseEvent
}

function key(over: Partial<KeyEvent> = {}): KeyEvent {
  return { name: "", ctrl: false, shift: false, meta: false, option: false, sequence: "" , ...over } as KeyEvent
}

describe("mouseSequence", () => {
  test("translates to panel-relative 1-based SGR coordinates", () => {
    expect(mouseSequence(mouse({ x: 12, y: 6 }), 10, 5, "vt200")).toBe("\x1b[<0;3;2M")
  })

  test("release uses the lowercase terminator", () => {
    expect(mouseSequence(mouse({ type: "up" }), 0, 0, "vt200")).toBe("\x1b[<0;11;6m")
  })

  test("drag adds the motion bit", () => {
    expect(mouseSequence(mouse({ type: "drag", isDragging: true }), 0, 0, "drag")).toBe("\x1b[<32;11;6M")
  })

  test("scroll maps to wheel buttons", () => {
    expect(mouseSequence(mouse({ type: "scroll", scroll: { direction: "up", delta: 1 } }), 0, 0, "vt200")).toBe(
      "\x1b[<64;11;6M",
    )
    expect(mouseSequence(mouse({ type: "scroll", button: 65 }), 0, 0, "vt200")).toBe(
      "\x1b[<65;11;6M",
    )
    expect(mouseSequence(mouse({ type: "scroll", scroll: { direction: "down", delta: 1 } }), 0, 0, "vt200")).toBe(
      "\x1b[<65;11;6M",
    )
  })

  test("modifiers add the xterm bits", () => {
    expect(
      mouseSequence(mouse({ modifiers: { shift: true, alt: true, ctrl: true } }), 0, 0, "vt200"),
    ).toBe("\x1b[<28;11;6M")
  })

  test("respects the tracking mode", () => {
    const modes: MouseMode[] = ["none", "x10", "vt200", "drag", "any"]
    expect(mouseSequence(mouse(), 0, 0, "none")).toBeUndefined()
    expect(mouseSequence(mouse({ type: "up" }), 0, 0, "x10")).toBeUndefined()
    expect(mouseSequence(mouse({ type: "move" }), 0, 0, "vt200")).toBeUndefined()
    expect(mouseSequence(mouse({ type: "move" }), 0, 0, "any")).toBeUndefined()
    expect(mouseSequence(mouse({ type: "move", isDragging: true }), 0, 0, "any")).toBe("\x1b[<32;11;6M")
  })
})

describe("reserved keys", () => {
  test("Ctrl+C and Ctrl+B stay with NoCowboy", () => {
    expect(reserved(key({ ctrl: true, name: "c" }))).toBe(true)
    expect(reserved(key({ ctrl: true, name: "b" }))).toBe(true)
    expect(reserved(key({ ctrl: true, name: "x" }))).toBe(false)
    expect(reserved(key({ name: "c" }))).toBe(false)
  })

  test("Ctrl+\\ detaches", () => {
    expect(detachKey(key({ ctrl: true, name: "\\" }))).toBe(true)
    expect(detachKey(key({ ctrl: true, name: "backslash" }))).toBe(true)
    expect(detachKey(key({ name: "\\" }))).toBe(false)
  })
})
