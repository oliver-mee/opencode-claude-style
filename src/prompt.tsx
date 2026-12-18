/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import type { SlotMap } from "@opencode/plugin/tui/context"
import { RGBA, TextAttributes, Yoga, type BoxRenderable, type Renderable, type TextRenderable } from "@opentui/core"
import { onAnimationTick } from "@opentui/solid"
import { useTerminalDimensions } from "./dims"
import { autocompleteChrome } from "./autocomplete"
import {
  createEffect,
  createMemo,
  createRoot,
  createSignal,
  For,
  getOwner,
  Match,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js"
import {
  formatClock,
  formatDuration,
  formatTokens,
  lastTurn,
  modeLabel,
  truncateEnd,
  turnProgress,
  turnVerb,
} from "./format"
import { turnMessages } from "./data"
import { claude, pick, spinnerFrames, spinnerVerbs, tips } from "./palette"
import { ACCEPT_COMMAND, dismissSuggestion, suggestion } from "./suggest"
import type { ResolvedOptions } from "./config"
import { type Detached, detach } from "./detach"
import { blankBar, drawn, find, idOf, interceptSetter, isTextarea, onBeforeRender, placeBefore, placeIn, textOf, debug } from "./tree"
import { StatusLine } from "./statusline"
import { SessionStatus } from "./session-status"
import { findTranscript, useTranscript } from "./transcript"
import { useHints } from "./usage"

type Context = Plugin.Context
type FooterInput = SlotMap["prompt.footer"]

/** The padding OpenCode puts on each side of the home screen and the session column. */
export function gutter(width: number) {
  return width < 44 ? 1 : 2
}

/** Placeholder examples phrased like Claude Code's `Try "…"` suggestions. */
export const placeholders = {
  normal: [
    "fix lint errors",
    "how does <filepath> work?",
    "refactor <filepath>",
    "write a test for <filepath>",
    "edit <filepath> to...",
  ],
  shell: ["git status", "ls -la", "npm test"],
}

/** What the prompt's hidden agent row says: the current agent and its color. */
type Agent = {
  name: string
  color: RGBA
  auto: boolean
  /** OpenCode's workspace-limit warning from the same row ("$1.20 left", "Limit reached"), in its color. */
  limit?: { text: string; color: RGBA }
}
type PromptInput = Renderable & { cursorColor: RGBA }

/**
 * The parts of OpenCode's prompt this restyles, found from the footer row our
 * mode line sits in. The prompt is a box holding, in order: the input box with
 * the colored bar down its left, a blank row under it, and the footer row.
 */
function promptParts(footer: Renderable, ours: WeakSet<Renderable>) {
  const anchor = footer.parent
  if (!anchor) return
  const rows = drawn(anchor).filter((node) => !ours.has(node))
  const index = rows.indexOf(footer)
  const bar = rows[index - 2]
  const blank = rows[index - 1]
  if (!bar || !blank) return
  const textarea = find(bar, isTextarea)
  const input = textarea?.parent
  if (!textarea || !input) return
  // The agent and model row: the sibling after the text input.
  const siblings = drawn(input)
  const meta = siblings[siblings.indexOf(textarea) + 1]
  return { anchor, bar, blank, input, textarea, meta }
}

function sameAgent(a: Agent | undefined, b: Agent | undefined) {
  if (!a || !b) return a === b
  return a.name === b.name && a.color.equals(b.color) && a.auto === b.auto &&
    a.limit?.text === b.limit?.text && (a.limit?.color.equals(b.limit!.color) ?? !b.limit)
}

/** Whether two of OpenCode's placeholders are the same one, allowing for truncation ("…") to the width. */
function samePlaceholder(a: string, b: string | undefined) {
  if (b === undefined) return false
  const x = a.replace(/…$/, "")
  const y = b.replace(/…$/, "")
  return x.startsWith(y) || y.startsWith(x)
}

/** OpenCode's limit warning in the prompt's agent row (`limitLabel` in its usage component). */
const LIMIT_TEXT = /^(Limit reached|\$[\d.,]+[kKmM]? left)$/

/** The current agent, read from the prompt by PromptChrome, for the mode line. */
const [agent, setAgent] = createSignal<Agent | undefined>(undefined, { equals: sameAgent })

/**
 * The mode line, "⏵⏵ Build · auto (shift+tab to cycle)", in place of
 * OpenCode's directory under the prompt. While busy, keep the native interrupt
 * state and put the agent label beside it when the custom spinner is in use.
 * Returns a function that releases it for good.
 */
export function claimModeLine(context: Context, footerInset: number, spinner: boolean) {
  return createRoot((dispose) => {
    const busy = createMemo(() => {
      const route = context.ui.router.current()
      return route.type === "session" && context.data.session.status(route.sessionID) === "running"
    })
    createEffect(() => {
      const running = busy()
      if (running && !spinner) return
      onCleanup(
        context.ui.slot({
          ...(running ? { prepend: "prompt.footer.status" as const } : { replace: "prompt.footer.status" as const }),
          render: (input: FooterInput) => (
            <box flexDirection="row" flexGrow={running ? 0 : 1} flexShrink={1} minWidth={0}
              paddingLeft={input.sessionID ? footerInset : 0} marginRight={running ? 1 : 0}>
              <ModeLine context={context} agent={agent()} shell={input.mode === "shell"} busy={busy()} />
            </box>
          ),
        }),
      )
    })
    return dispose
  })
}

/**
 * Everything around OpenCode's prompt, from one component OpenCode mounts at the
 * start of the prompt's footer row (on the home screen and in sessions alike):
 *
 * - The prompt restyled like Claude Code's input: two full-width rules around it,
 *   `❯` in place of the colored bar, no agent and model row (the agent moves to
 *   the mode line; the model isn't shown, as in Claude Code), and Claude Code's
 *   placeholder suggestions.
 *
 * Plugins can't configure the inside of the prompt, so its parts are found in the
 * rendered tree. If OpenCode's layout changes so they can't be found, the prompt
 * is left as OpenCode draws it and the mode line stays empty. The mode line
 * itself is in a slot of its own (see claimModeLine).
 */
export function PromptChrome(props: { context: Context; options: ResolvedOptions; input: FooterInput }) {
  const context = props.context
  const theme = () => context.theme
  const dims = useTerminalDimensions()
  const owner = getOwner()
  const autocomplete = autocompleteChrome(context)
  const ours = new WeakSet<Renderable>()
  let row: Renderable | undefined

  const ruled = () => props.options.promptStyle.border === "rules"
  const edge = () => props.input.sessionID ? -props.options.layout.gutter : -gutter(dims().width)
  const rule = () => (
    <box height={1} marginLeft={edge()} marginRight={edge()} flexShrink={0} border={["top"]} borderColor={theme().border.base} />
  )
  const nodes: Detached<null>[] = []
  const make = (render: () => unknown) => {
    const d = detach(owner, null, render)
    ours.add(d.node)
    nodes.push(d)
    return d.node
  }
  let top: Renderable | undefined
  let bottom: Renderable | undefined
  let marker: Renderable | undefined
  let sessionStatus: Renderable | undefined
  let hidden: Renderable[] = []
  let nativeSpinner: Renderable | undefined
  const patched = new WeakSet<Renderable>()
  /** How to put back what we changed on OpenCode's nodes, run when the plugin is turned off. */
  const undo: Array<() => void> = []
  let textarea: Renderable | undefined
  let coloredCursor: { input: PromptInput; previous: RGBA; accent: RGBA } | undefined
  function restoreCursor() {
    if (coloredCursor && !coloredCursor.input.isDestroyed && coloredCursor.input.cursorColor.equals(coloredCursor.accent)) {
      coloredCursor.input.cursorColor = coloredCursor.previous
    }
    coloredCursor = undefined
  }
  /** OpenCode's latest placeholder (empty in a session), and the suggested prompt showing in its place. */
  let theirs: unknown
  let wrapped = false
  let shown: string | undefined
  /** The prompt's outer box, which has to stay on screen. */
  let prompt: Renderable | undefined
  /** OpenCode's row limit for the input, and ours under it while the prompt would run off the screen. */
  let theirMax: number | undefined
  let cap: number | undefined
  let screen: number | undefined
  const suggested = () => (props.options.suggestions ? suggestion(context, props.input.sessionID) : undefined)

  if (props.options.suggestions) {
    context.keymap.layer(() => ({
      priority: 10,
      enabled: () => !!suggested(),
      commands: [
        {
          id: ACCEPT_COMMAND,
          title: "Accept the suggested prompt",
          group: "Prompt",
          bind: "tab",
          // Only into an empty, focused prompt; otherwise tab does what it usually does.
          run() {
            const text = suggested()
            const input = textarea as { plainText?: string; focused?: boolean; insertText?: (text: string) => void } | undefined
            if (!text || !input?.insertText || !input.focused || input.plainText) return false
            input.insertText(text)
            dismissSuggestion(props.input.sessionID)
          },
        },
      ],
      bindings: [ACCEPT_COMMAND],
    }))
  }

  const syncUnsafe = () => {
    if (!row || row.isDestroyed || !row.parent) return
    const footer = row.parent
    const parts = promptParts(footer, ours)
    if (!parts) return
    autocomplete.sync(parts.anchor)
    const interrupt = props.options.spinner && props.input.sessionID &&
      context.data.session.status(props.input.sessionID) === "running"
      ? find(footer, (node) => /^esc (again to )?interrupt$/.test(textOf(node) ?? "")) : undefined
    const siblings = interrupt?.parent && drawn(interrupt.parent)
    const spinner = interrupt && siblings?.[siblings.indexOf(interrupt) - 1]
    if (nativeSpinner !== spinner) {
      if (nativeSpinner && !nativeSpinner.isDestroyed) nativeSpinner.visible = true
      nativeSpinner = spinner
      if (nativeSpinner) nativeSpinner.visible = false
    }
    const label = parts.meta && find(parts.meta, (node) => textOf(node) !== undefined && textOf(node) !== "")
    const name = textOf(label)
    const color = (label as { fg?: RGBA } | undefined)?.fg
    // In a narrow terminal OpenCode drops the agent from the row; keep the last one.
    const here = context.location ?? context.data.location.default()
    const known = (context.data.location.agent.list(here) ?? []).some(
      (a) => a.id.toLowerCase() === name?.toLowerCase() || a.name.toLowerCase() === name?.toLowerCase(),
    )
    const read = !!(label && name && color && known)
    if (read) {
      // OpenCode renders its live auto-accept indicator just after the agent label.
      const labels = label!.parent ? drawn(label!.parent) : []
      const auto = textOf(labels[labels.indexOf(label!) + 1]) === "auto"
      const warning = find(parts.meta!, (node) => LIMIT_TEXT.test(textOf(node) ?? ""))
      const warningColor = (warning as { fg?: RGBA } | undefined)?.fg
      setAgent({ name: name!, color: color!, auto, limit: warning && warningColor ? { text: textOf(warning)!, color: warningColor } : undefined })
    }

    if (!patched.has(parts.bar)) {
      patched.add(parts.bar)
      const bar = blankBar(parts.bar)
      if (bar) undo.push(bar)
      placeholder(parts.textarea)
      limitHeight(parts.textarea)
    }
    textarea = parts.textarea
    const promptInput = textarea as PromptInput
    const cursorColor = props.options.promptStyle.cursorColor
    const accent = cursorColor === "accent" ? theme().hue.interactive[200]
      : cursorColor === "terminal" ? undefined : RGBA.fromHex(cursorColor)
    if (coloredCursor && (coloredCursor.input !== promptInput || !accent || !coloredCursor.accent.equals(accent))) restoreCursor()
    if (accent && promptInput.cursorColor?.equals(theme().text.base) && !promptInput.cursorColor.equals(accent)) {
      coloredCursor = { input: promptInput, previous: promptInput.cursorColor, accent }
      promptInput.cursorColor = accent
    }
    prompt = parts.anchor
    // A suggestion came or went: put OpenCode's placeholder through the wrapper again.
    if (suggested() !== shown && wrapped) (parts.textarea as unknown as { placeholder: unknown }).placeholder = theirs
    // Drop the blank line above the input so the rules hug it, and pull the text
    // in so it sits two columns after the `❯`, as in Claude Code.
    // OpenTUI's padding props are write-only (reading gives undefined) and every
    // write asks for a frame, so compare through getPadding.
    const input = parts.input
    const before = { top: input.getPadding(Yoga.Edge.Top).value, left: input.getPadding(Yoga.Edge.Left).value }
    if (!patched.has(input)) {
      patched.add(input)
      undo.push(() => {
        if (input.isDestroyed) return
        input.paddingTop = before.top
        input.paddingLeft = before.left
      })
    }
    if (before.top !== 0) input.paddingTop = 0
    if (before.left !== 1) input.paddingLeft = 1
    // The agent row goes only once the mode line has an agent to show (this one, or
    // the last one when a narrow terminal drops it); until then it stays as drawn.
    const haveAgent = read || !!agent()
    if (parts.meta && !haveAgent && !parts.meta.visible) parts.meta.visible = true
    const hide = [haveAgent ? parts.meta : undefined, parts.blank].filter((node): node is Renderable => !!node)
    for (const node of hide) if (node.visible) node.visible = false
    hidden = [parts.meta, parts.blank].filter((node): node is Renderable => !!node)

    top ??= make(rule)
    bottom ??= make(rule)
    marker ??= make(() => (
      <box position="absolute" top={ruled() ? 1 : 0} left={0} zIndex={1}>
        <text fg={props.input.mode === "shell" ? theme().text.action.primary.selected : theme().text.base} wrapMode="none" selectable={false}>
          {props.input.mode === "shell" ? "!" : props.options.promptStyle.marker}
        </text>
      </box>
    ))
    top.visible = ruled()
    bottom.visible = ruled()
    placeBefore(top, parts.bar)
    // Order: bottom rule, session status (if any), footer. Each node is placed
    // before the one after it; placing both before the footer would swap them on
    // every pass and redraw forever.
    let below: Renderable = footer
    if (props.options.sessionStatus && props.input.sessionID) {
      sessionStatus ??= make(() => (
        <SessionStatus
          context={context}
          sessionID={() => props.input.sessionID}
          fields={props.options.footerFields}
          gap={props.options.layout.footerGap}
          inset={props.options.layout.footerInset}
        />
      ))
      placeBefore(sessionStatus, footer)
      below = sessionStatus
    }
    placeBefore(bottom, below)
    placeIn(marker, parts.anchor)
  }

  /**
   * OpenCode lets the input grow to at least six rows whatever the terminal's
   * height. On a short home screen nothing above the prompt can give way, so the
   * prompt runs off the bottom: the text you type lands below the screen while the
   * cursor sticks to the last row. Route OpenCode's limit through `cap` instead.
   */
  function limitHeight(textarea: Renderable) {
    const current = textarea.getMaxHeight()
    // Unit 1 is a number of rows; anything else (a percentage, say) is left alone.
    theirMax = current.unit === 1 ? current.value : undefined
    const restore = interceptSetter<unknown>(textarea, "maxHeight", (value, set) => {
      theirMax = typeof value === "number" ? value : undefined
      set(theirMax !== undefined && cap !== undefined ? Math.min(theirMax, cap) : value)
    })
    if (restore) undo.push(() => {
      restore()
      if (!textarea.isDestroyed && theirMax !== undefined) (textarea as unknown as { maxHeight: number }).maxHeight = theirMax
    })
  }

  /**
   * After each frame, lower the cap by however far that frame's prompt ran past
   * the bottom of the screen, and draw again, so the input scrolls within the rows
   * it has. Layout is native and can't be run ahead, so an overflow shows for one
   * frame. The cap is lifted once the prompt is empty or the terminal is resized.
   */
  const fitUnsafe = () => {
    if (!textarea || textarea.isDestroyed || !prompt || prompt.isDestroyed || theirMax === undefined) return
    const height = context.renderer.root.height
    if (height !== screen) {
      screen = height
      cap = undefined
    } else {
      const overflow = prompt.y + prompt.height - height
      if (overflow > 0) cap = Math.max(1, textarea.height - overflow)
      else if (!textOf(textarea)) cap = undefined
    }
    const limit = cap === undefined ? theirMax : Math.min(theirMax, cap)
    if (textarea.getMaxHeight().value === limit) return
    const input = textarea as unknown as { maxHeight: number }
    input.maxHeight = theirMax
    context.renderer.requestRender()
  }

  const fit = () => {
    try {
      fitUnsafe()
    } catch (error) {
      debug("fit failed", error)
    }
  }

  /**
   * Claude Code's suggestions in place of OpenCode's: `Try "fix lint errors"`.
   * OpenCode rotates its placeholder every so often; each time it does, the next
   * suggestion here shows instead. After a turn, the suggested next prompt (if
   * suggestions are on) shows instead of either.
   */
  function placeholder(textarea: Renderable) {
    let turn = -1
    let last: string | undefined
    // The input's own width: with the sidebar open it's much narrower than the terminal.
    const fit = (text: string) =>
      truncateEnd(text, Math.max(1, (textarea.width || dims().width - 2 * gutter(dims().width) - 4) - 1))
    const restore = interceptSetter<unknown>(textarea, "placeholder", (value, set) => {
      theirs = value
      const shell = props.input.mode === "shell" || (typeof value === "string" && value.startsWith("Run a command"))
      shown = shell ? undefined : suggested()
      if (shown) return set(fit(shown))
      if (typeof value !== "string" || !value) return set(value)
      // OpenCode re-truncates the same placeholder to the width on resize; only a new one moves on.
      if (!samePlaceholder(value, last)) turn++
      last = value
      const list = shell ? placeholders.shell : placeholders.normal
      const example = list[turn % list.length]
      set(fit(shell ? `Run a command… "${example}"` : `Try "${example}"`))
    })
    // Go through the wrapper once, for the placeholder already showing.
    const input = textarea as unknown as { placeholder: unknown }
    input.placeholder = input.placeholder
    wrapped = !!restore
    if (restore) undo.push(() => {
      restore()
      // Show OpenCode's own placeholder again.
      if (!textarea.isDestroyed) input.placeholder = theirs
    })
  }

  const sync = () => {
    try {
      syncUnsafe()
    } catch (error) {
      debug("sync failed", error)
    }
  }

  onMount(() => {
    const timer = setTimeout(sync, 0)
    const poll = setInterval(sync, 150)
    context.renderer.on("frame", fit)
    onCleanup(() => {
      clearTimeout(timer)
      clearInterval(poll)
      autocomplete.dispose()
      if (nativeSpinner && !nativeSpinner.isDestroyed) nativeSpinner.visible = true
      context.renderer.off("frame", fit)
      cap = undefined
      restoreCursor()
      for (const step of undo.splice(0).reverse()) step()
      for (const node of hidden) if (!node.isDestroyed) node.visible = true
      for (const node of nodes) node.dispose()
    })
  })

  // Draws nothing; it's here to find the prompt from. Absolute, so the footer row
  // doesn't put a gap after it.
  return <box ref={(r: Renderable) => (row = r)} position="absolute" width={0} height={0} />
}

/**
 * The agent and its auto-accept indicator, in the agent's color. It drops the
 * cycle hint, then the words, as the terminal narrows.
 */
function ModeLine(props: { context: Context; agent?: Agent; shell: boolean; busy: boolean }) {
  const theme = () => props.context.theme
  const dims = useTerminalDimensions()
  const cycle = () => props.context.keymap.shortcuts("agent.cycle")[0] ?? "tab"
  const hints = useHints()
  const text = (): { main: string; hint?: string } | undefined => {
    if (!props.agent && !props.shell) return
    const label = props.shell ? { glyph: "!", name: "shell" } : modeLabel(props.agent!.name)
    const width = dims().width
    if (width < 50) return { main: label.glyph }
    const name = label.name.charAt(0).toUpperCase() + label.name.slice(1)
    const auto = !props.shell && label.name === "build" && props.agent?.auto
    const main = `${label.glyph} ${name}${auto ? " · auto" : ""}`
    if (width < 70 || props.shell || props.busy || !hints()) return { main }
    return { main, hint: ` (${cycle()} to cycle)` }
  }
  const color = () => {
    if (props.shell) return theme().text.action.primary.selected
    const name = props.agent?.name.toLowerCase()
    const location = props.context.location ?? props.context.data.location.default()
    const info = props.context.data.location.agent.list(location)?.find((a) => a.id === name || a.name.toLowerCase() === name)
    // Claude Code's colors for the two built-in modes, unless you've picked one.
    // Every theme has these base hues, though the types only list the semantic ones.
    const hue = theme().hue as unknown as Record<string, Record<number, RGBA> | undefined>
    if (!info?.color && name === "build") return hue.purple?.[200] ?? props.agent?.color
    if (!info?.color && name === "plan") return hue.cyan?.[200] ?? props.agent?.color
    return props.agent?.color
  }
  return (
    <Show when={text()}>
      {(t: () => { main: string; hint?: string }) => (
        <text wrapMode="none" selectable={false}>
          <span style={{ fg: color() }}>{t().main}</span>
          <span style={{ fg: theme().text.muted }}>{t().hint ?? ""}</span>
          {props.agent?.limit && !props.shell ? <span style={{ fg: props.agent.limit.color }}>{`  ${props.agent.limit.text}`}</span> : ""}
        </text>
      )}
    </Show>
  )
}

/**
 * The lines above the prompt: Claude Code's spinner while the session is busy.
 * Once the turn has finished, "✻ Worked for 12s · done 4:00 PM", unless the
 * transcript already shows that after the reply. Then the status line, if one is
 * set (OpenCode has no slot under the prompt in a session).
 */
export function Status(props: { context: Context; options: ResolvedOptions; sessionID: string }) {
  const context = props.context
  const theme = () => context.theme
  let box: Renderable | undefined
  let permissionAnchor: Renderable | undefined
  if (props.options.prompt) onMount(() => {
    const transcript = box && findTranscript(box)
    const column = transcript?.parent?.parent
    if (!transcript || !column) return
    // Only touch the session column that owns both the transcript and composer.
    let composer = box
    while (composer?.parent && composer.parent !== column) composer = composer.parent
    if (composer?.parent !== column || composer === transcript.parent) return

    const { gutter, bottomPadding } = props.options.layout
    const padding = () => [Yoga.Edge.Left, Yoga.Edge.Right, Yoga.Edge.Bottom].map((edge) => column.getPadding(edge).value)
    const setPadding = (left: number, right: number, bottom: number) => {
      column.paddingLeft = left
      column.paddingRight = right
      column.paddingBottom = bottom
    }
    let previous = padding()
    const sync = () => {
      if (column.isDestroyed) return
      const current = padding()
      if (current[0] === gutter && current[1] === gutter && current[2] === bottomPadding) return
      previous = current.map((value, index) => value === (index === 2 ? bottomPadding : gutter) ? previous[index] : value)
      setPadding(gutter, gutter, bottomPadding)
    }
    sync()
    context.renderer.on("frame", sync)
    onCleanup(() => {
      context.renderer.off("frame", sync)
      if (!column.isDestroyed) setPadding(previous[0], previous[1], previous[2])
    })
  })
  if (props.options.prompt) onMount(() => {
    const host = box
    const anchor = permissionAnchor
    if (!host || !anchor) return
    let panel: BoxRenderable | undefined
    let header: TextRenderable | undefined
    let background: RGBA | undefined
    let attributes: number | undefined
    function restore() {
      if (panel && !panel.isDestroyed && background) panel.backgroundColor = background
      if (header && !header.isDestroyed && attributes !== undefined) header.attributes = attributes
    }
    const stop = onBeforeRender(anchor, () => {
      const composer = host.parent
      const next = (composer ? find(composer, (node) => idOf(node) === "session.permission") : undefined) as BoxRenderable | undefined
      if (next !== panel) {
        restore()
        panel = next
        background = panel?.backgroundColor
        const title = panel && find(panel, (node) => textOf(node) === "Permission required")
        const titleRow = title?.parent
        const headerRows = titleRow?.parent && drawn(titleRow.parent)
        const targetRow = titleRow && headerRows?.[headerRows.indexOf(titleRow) + 1]
        header = (targetRow && drawn(targetRow).filter((node) => !!textOf(node)).at(-1) || title) as TextRenderable | undefined
        attributes = header?.attributes
      }
      if (panel && !panel.backgroundColor.equals(theme().background.base)) panel.backgroundColor = theme().background.base
      if (header && attributes !== undefined && header.attributes !== (attributes | TextAttributes.BOLD)) {
        header.attributes = attributes | TextAttributes.BOLD
      }
    })
    onCleanup(() => { stop(); restore() })
  })
  if (props.options.transcript) useTranscript(context, () => props.sessionID, () => box)
  const busy = () => context.data.session.status(props.sessionID) === "running"
  const thought = createMemo(() => {
    if (busy() || props.options.transcript) return
    const messages = turnMessages(context, props.sessionID)
    const turn = lastTurn(messages)
    const user = messages.findLast((m) => m.type === "user")
    if (!turn?.end || turn.failed || !user) return
    return `${turnVerb(user.id)} for ${formatDuration(turn.end - turn.start)} · done ${formatClock(turn.end)}`
  })
  return (
    <box ref={(r: Renderable) => (box = r)} flexDirection="column" flexShrink={0}>
      <Show when={props.options.prompt}>
        <box ref={(r: Renderable) => (permissionAnchor = r)} position="absolute" width={0} height={0} />
      </Show>
      <Show when={props.options.spinner}>
        <Switch>
          <Match when={busy()}>
            <Spinner context={context} sessionID={props.sessionID} nativeInterrupt={props.options.prompt} />
          </Match>
          <Match when={thought()}>
            <box flexDirection="row" paddingBottom={1} flexShrink={0}>
              <text fg={theme().text.muted} wrapMode="none">
                ✻ {thought()}
              </text>
            </box>
          </Match>
        </Switch>
      </Show>
      <Show when={!props.options.sessionStatus && props.options.statusLine}>
        {(config: () => NonNullable<ResolvedOptions["statusLine"]>) => (
          <StatusLine context={context} config={config()} sessionID={props.sessionID} />
        )}
      </Show>
    </box>
  )
}

/**
 * Claude Code's status line while the session is busy:
 * "✻ Pondering… (12s · ↓ 1.2k tokens · thinking)", timed from when the run started, with
 * a tip underneath. The glyph cycles and the verb shimmers.
 */
function Spinner(props: { context: Context; sessionID: string; nativeInterrupt: boolean }) {
  const theme = () => props.context.theme
  const dims = useTerminalDimensions()
  const [tick, setTick] = createSignal(0)
  const mounted = Date.now()
  const verb = spinnerVerbs[Math.floor(Math.random() * spinnerVerbs.length)]
  const tip = tips[Math.floor(Math.random() * tips.length)]
  // OpenTUI's shared animation clock, so the spinner draws in OpenCode's own frames.
  onAnimationTick(1000 / 120, () => setTick((t) => t + 1))

  const progress = createMemo(() => turnProgress(turnMessages(props.context, props.sessionID)))
  // When this run started: a queued prompt waits before it runs, so its own time is too early.
  const busySince = () => {
    const busy = props.context.data.session.get(props.sessionID)?.time.busy
    return typeof busy === "number" && Number.isFinite(busy) ? busy : undefined
  }
  const glyph = () => spinnerFrames[tick() % spinnerFrames.length]
  // OpenCode spells the key "escape"; Claude Code (and OpenCode's own hint) say "esc".
  const interrupt = () => props.context.keymap.shortcuts("session.interrupt")[0]?.replace(/\bescape\b/, "esc")
  const details = () => {
    tick()
    const p = progress()
    const parts = [
      formatDuration(Date.now() - (busySince() ?? p?.start ?? mounted)),
      p?.tokens ? `↓ ${formatTokens(p.tokens)}` : undefined,
      p?.thinking ? "thinking" : p?.usingTool ? "using tools" : undefined,
      !props.nativeInterrupt && interrupt() ? `${interrupt()} to interrupt` : undefined,
    ]
    const room = dims().width - 34
    for (const index of [0, 1]) {
      if (parts.filter(Boolean).join(" · ").length <= room) break
      parts[index] = undefined
    }
    return parts.filter(Boolean).join(" · ")
  }
  const shimmer = () => pick(claude.shimmer, props.context.themeMode)
  const label = `${verb}…`
  // A three-character highlight that sweeps across the verb, then pauses briefly.
  const sweep = () => (tick() % (label.length + 8)) - 2

  return (
    <box flexDirection="column" paddingBottom={1} flexShrink={0}>
      <text wrapMode="none" truncate selectable={false}>
        <span style={{ fg: claude.body }}>{glyph()} </span>
        <For each={Array.from(label)}>
          {(char, i) => <span style={{ fg: Math.abs(i() - sweep()) <= 1 ? shimmer() : claude.body }}>{char}</span>}
        </For>
        <span style={{ fg: theme().text.muted }}>{details() ? ` (${details()})` : ""}</span>
      </text>
      <Show when={dims().width >= 88 && dims().height >= 20}>
        <text fg={theme().text.muted} wrapMode="none" truncate selectable={false}>
          {"  ⎿  Tip: "}
          {tip}
        </text>
      </Show>
    </box>
  )
}
