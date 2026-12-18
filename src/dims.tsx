/** @jsxImportSource @opentui/solid */
// In a .tsx file on purpose: OpenCode maps solid-js to its own copy only for JSX
// modules, and a signal made with another copy isn't tracked by its components.
import type { CliRenderer } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { type Accessor, createSignal } from "solid-js"

const shared = new WeakMap<CliRenderer, Accessor<{ width: number; height: number }>>()

/**
 * The terminal's size, shared by every component of ours. OpenTUI's own
 * useTerminalDimensions adds a resize listener per call, and together with
 * OpenCode's they can pass the renderer's listener budget and print
 * MaxListenersExceededWarning over the TUI (OpenCode 2.6 shares one the same way).
 */
export function useTerminalDimensions() {
  const renderer = useRenderer()
  const existing = shared.get(renderer)
  if (existing) return existing
  const [dimensions, setDimensions] = createSignal({ width: renderer.width, height: renderer.height })
  renderer.on("resize", (width: number, height: number) => setDimensions({ width, height }))
  shared.set(renderer, dimensions)
  return dimensions
}
