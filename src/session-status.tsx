/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import { useTerminalDimensions } from "./dims"
import { basename } from "node:path"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack, type Accessor } from "solid-js"
import { fitFooter, footerSeparator, type FooterField } from "./config"
import { formatCount } from "./format"
import { sessionUsage } from "./usage"

// Read-only subset of the OpenViking plugin's controls contract. Calls go to
// the connected OpenCode server and use that location's OpenViking settings.
const controls = {
  id: "openviking.controls",
  methods: {
    status: { input: { type: "object" }, output: { type: "object" } },
    recall: {
      input: { type: "object", properties: { sessionID: { type: "string" } }, required: ["sessionID"] },
      output: { type: "object" },
    },
  },
  events: {},
} as const

type Connection = "ok" | "error" | "disabled"

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })

export function SessionStatus(props: { context: Plugin.Context; sessionID: Accessor<string | undefined>; fields: readonly FooterField[]; gap: number; inset: number }) {
  const { context } = props
  const theme = () => context.theme
  const dims = useTerminalDimensions()
  const [width, setWidth] = createSignal(0)
  const columns = () => Math.max(1, (width() || dims().width) - props.inset)
  const session = () => {
    const id = props.sessionID()
    return id ? context.data.session.get(id) : undefined
  }
  const location = () => session()?.location ?? context.location ?? context.data.location.default()
  // Effects that call the OpenViking plugin depend on the directory, not the location
  // object, which can change identity on every session update.
  const directory = createMemo(() => location().directory)
  const usage = createMemo(() => sessionUsage(context, props.sessionID()))
  const model = createMemo(() => {
    const selected = context.ui.model.current()
    if (!selected) return ""
    const info = context.data.location.model.list(location())?.find(
      (m) => m.providerID === selected.providerID && m.id === selected.modelID,
    )
    return info?.name ?? selected.modelID
  })
  const effort = () => context.ui.model.current()?.variant
  const [connection, setConnection] = createSignal<Connection>()
  const [recall, setRecall] = createSignal<number>()

  createEffect(() => {
    if (!props.fields.includes("openviking")) return
    const id = props.sessionID()
    if (!id || typeof context.client.rpc !== "function") return
    directory()
    const current = untrack(location)
    const rpc = context.client.rpc(controls)
    const controller = new AbortController()
    const refresh = async () => {
      const options = { location: current, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) }
      const status = await rpc.status({}, options).catch(() => undefined) as
        | { effective?: { enabled?: boolean }; connection?: { state?: Connection } }
        | undefined
      if (!controller.signal.aborted) {
        setConnection(status?.effective?.enabled === false ? "disabled" : status?.connection?.state)
      }
    }
    void refresh()
    const timer = setInterval(refresh, 120_000)
    onCleanup(() => {
      controller.abort()
      clearInterval(timer)
      setConnection(undefined)
    })
  })

  createEffect(() => {
    if (!props.fields.includes("openviking")) return
    const id = props.sessionID()
    if (!id || typeof context.client.rpc !== "function") return
    directory()
    const current = untrack(location)
    // Refresh as a turn starts and ends, and discard replies from the previous session.
    context.data.session.status(id)
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])
    void context.client.rpc(controls).recall({ sessionID: id }, { location: current, signal })
      .then((result) => {
        const view = result as { state?: string; turns?: unknown[] } | undefined
        if (!controller.signal.aborted) setRecall(view?.state === "available" && Array.isArray(view.turns) ? view.turns.length : undefined)
      })
      .catch(() => { if (!controller.signal.aborted) setRecall(undefined) })
    // Keep showing the last count until the new reply lands, so it doesn't blink at
    // every turn; a different session starts blank.
    onCleanup(() => controller.abort())
  })
  createEffect(on(props.sessionID, () => setRecall(undefined), { defer: true }))

  const percent = () => usage()?.percent
  const barLength = () => columns() < 70 ? 5 : 10
  const filled = () => Math.floor(barLength() * Math.max(0, Math.min(100, percent() ?? 0)) / 100)
  const barColor = () => {
    const used = percent() ?? 0
    const feedback = theme().text.feedback
    if (used < 50) return feedback.success.base
    if (used < 65) return feedback.warning.base
    if (used < 80) return theme().hue.interactive[200]
    return feedback.error.base
  }

  const values = {
    model,
    effort,
    directory: () => basename(location().directory),
    tokens: () => usage() ? formatCount(usage()!.tokens) : undefined,
    context: () => percent() === undefined ? undefined : `${percent()}%`,
    cache: () => {
      const u = usage()
      return u?.cacheHitPercent !== undefined && !u.coldStart ? `${u.cacheHitPercent}% cache` : undefined
    },
    cost: () => {
      const id = props.sessionID()
      const total = id ? context.data.session.cost(id) : 0
      if (!(total > 0)) return undefined
      // Spend in subagents below a top-level session, as OpenCode's footer shows it.
      const own = session()?.parentID ? total : (session()?.cost ?? total)
      const sub = Math.max(0, total - own)
      return sub > 0 ? `${usd.format(total)} (${usd.format(sub)} sub)` : usd.format(total)
    },
    openviking: () => connection() === "ok" ? "OV ✓" : connection() === "error" ? "OV unavailable"
      : connection() === "disabled" ? "OV off" : recall() ? "OV" : undefined,
  }
  const recallLabel = () => recall() ? ` · ${recall()} saved ${recall() === 1 ? "turn" : "turns"}` : ""
  const visible = createMemo(() => {
    const text: Partial<Record<FooterField, string>> = {}
    for (const field of props.fields) text[field] = values[field]()
    if (text.context) text.context = " ".repeat(barLength() + 1) + text.context
    if (text.openviking && columns() >= 88) text.openviking += recallLabel()
    return fitFooter(props.fields, text, columns())
  })

  return (
    <box paddingLeft={props.inset} marginBottom={props.gap} visible={visible().length > 0} flexShrink={0} width="100%"
      onSizeChange={function () { setWidth(this.width) }}>
      <text fg={theme().text.muted} wrapMode="none" truncate minWidth={0}>
        <For each={visible()}>{({ field, text }, index) => (
          <>
            {footerSeparator(visible()[index() - 1]?.field, field)}
            <Show when={field === "context"} fallback={
              <>
                <span style={{ fg: field === "openviking" && connection() === "ok" ? theme().text.feedback.success.base : theme().text.muted }}>
                  {field === "openviking" ? values.openviking() : text}
                </span>
                {field === "openviking" && columns() >= 88 ? recallLabel() : ""}
              </>
            }>
              <span style={{ bg: barColor() }}>{" ".repeat(filled())}</span>
              <span style={{ bg: theme().background.raised.base }}>{" ".repeat(barLength() - filled())}</span>
              {" "}<span style={{ fg: barColor() }}>{values.context()}</span>
            </Show>
          </>
        )}</For>
      </text>
    </box>
  )
}
