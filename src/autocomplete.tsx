/** @jsxImportSource @opentui/solid */
// In a .tsx file on purpose: OpenCode maps @opentui/core and solid-js to its own
// copies only for JSX modules, and this creates OpenTUI nodes.
import { TextRenderable, type RGBA, type BoxRenderable, type Renderable, type ScrollBoxRenderable } from "@opentui/core"
import type { Plugin } from "@opencode/plugin/tui"
import { childrenOf, drawn, textOf } from "./tree"

type Context = Plugin.Context
type Paint = { original: RGBA; applied: RGBA }
type PaintKey = "backgroundColor" | "fg"
type Painted = Renderable & Record<PaintKey, RGBA>

/** Style the native popup in place so OpenCode continues to own its rows and input. */
export function autocompleteChrome(context: Context) {
  const painted = new Map<Renderable, Partial<Record<PaintKey, Paint>>>()
  const markers = new Map<Renderable, TextRenderable>()
  const rowRails = new Set<TextRenderable>()
  let rails: { popup: BoxRenderable; original: BoxRenderable["customBorderChars"] } | undefined

  function restoreRails() {
    if (rails && !rails.popup.isDestroyed) rails.popup.customBorderChars = rails.original
    rails = undefined
  }

  function original(node: Renderable, key: PaintKey) {
    const current = (node as Painted)[key]
    const change = painted.get(node)?.[key]
    return change && current?.equals(change.applied) ? change.original : current
  }

  function color(node: Renderable, key: PaintKey, applied: RGBA) {
    const target = node as Painted
    const current = target[key]
    if (!current || current.equals(applied)) return
    const changes = painted.get(node) ?? {}
    changes[key] = { original: original(node, key), applied }
    painted.set(node, changes)
    target[key] = applied
  }

  function restore(node: Renderable) {
    if (!node.isDestroyed) {
      const target = node as Painted
      for (const [key, paint] of Object.entries(painted.get(node) ?? {}) as [PaintKey, Paint][]) {
        if (target[key]?.equals(paint.applied)) target[key] = paint.original
      }
      if (rowRails.has(node as TextRenderable) && textOf(node) === " ") (node as TextRenderable).content = "┃"
    }
    rowRails.delete(node as TextRenderable)
    painted.delete(node)
    markers.get(node)?.destroyRecursively()
    markers.delete(node)
  }

  return {
    sync(anchor: Renderable) {
      const theme = context.theme
      // V2's autocomplete is an absolute sibling of the prompt, with one scroll box.
      const popup = anchor.parent && childrenOf(anchor.parent).find((node) =>
        node.zIndex === 100 && childrenOf(node).some((child) => "verticalScrollBar" in child),
      ) as BoxRenderable | undefined
      const scroll = popup && childrenOf(popup).find((node) => "verticalScrollBar" in node) as ScrollBoxRenderable | undefined
      const live = new Set<Renderable>()
      if (!popup?.visible || rails?.popup !== popup) restoreRails()
      if (popup?.visible && scroll) {
        if (!rails && popup.customBorderChars) {
          // Retain the border's cell allocation, but paint no glyphs on either side.
          const original = popup.customBorderChars
          const blank = { ...original, vertical: " ", topLeft: " ", bottomLeft: " ", topRight: " ", bottomRight: " " }
          rails = { popup, original }
          popup.customBorderChars = blank
        }
        live.add(popup)
        live.add(scroll)
        color(popup, "backgroundColor", theme.background.base)
        color(scroll, "backgroundColor", theme.background.base)
        for (const row of drawn(scroll)) {
          const rail = drawn(row).find((node) => rowRails.has(node as TextRenderable) || textOf(node) === "┃") as TextRenderable | undefined
          const body = rail ? drawn(row).find((node) => node !== rail && "backgroundColor" in node) : row
          if (!body || !("backgroundColor" in body)) continue
          const background = original(body, "backgroundColor")
          const selected = background?.equals(theme.background.action.primary.focused) ?? false
          const confirming = background?.equals(theme.background.action.destructive.focused)
          if (confirming) continue
          live.add(row)
          live.add(body)
          color(body, "backgroundColor", theme.background.base)
          if (rail) {
            live.add(rail)
            rowRails.add(rail)
            if (textOf(rail) !== " ") rail.content = " "
          }
          const accent = theme.hue.interactive[200]
          for (const text of drawn(body)) {
            if (text === markers.get(row) || typeof textOf(text) !== "string") continue
            live.add(text)
            color(text, "fg", selected ? accent : theme.text.muted)
          }

          let marker = markers.get(row)
          if (!marker && selected) {
            marker = new TextRenderable(context.renderer, {
              content: "❯", position: "absolute", top: 0, left: 0, width: 1, height: 1,
              zIndex: 1, fg: accent, selectable: false,
            })
            row.add(marker)
            markers.set(row, marker)
          }
          if (marker) {
            marker.visible = selected
            marker.fg = accent
          }
        }
      }
      for (const node of [...painted.keys(), ...markers.keys(), ...rowRails]) if (!live.has(node)) restore(node)
    },
    dispose() {
      restoreRails()
      for (const node of [...painted.keys(), ...markers.keys(), ...rowRails]) restore(node)
    },
  }
}
