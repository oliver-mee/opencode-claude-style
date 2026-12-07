/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { basename } from "node:path"
import { createEffect, createMemo, createSignal, For, onCleanup, Show, type Accessor } from "solid-js"
import type { FooterField } from "./config"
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

export function SessionStatus(props: { context: Plugin.Context; sessionID: Accessor<string | undefined>; fields: readonly FooterField[]; gap: number; inset: number }) {
  const { context } = props
  const theme = () => context.theme
  const dims = useTerminalDimensions()
  const session = () => {
    const id = props.sessionID()
    return id ? context.data.session.get(id) : undefined
  }
  const location = () => session()?.location ?? context.location ?? context.data.location.default()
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
    const current = location()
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
    const current = location()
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
    onCleanup(() => {
      controller.abort()
      setRecall(undefined)
    })
  })

  const percent = () => usage()?.percent
  const barLength = () => dims().width < 70 ? 5 : 10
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
    directory: () => dims().width >= 55 ? basename(location().directory) : undefined,
    tokens: () => dims().width >= 55 && usage() ? formatCount(usage()!.tokens) : undefined,
    context: () => percent() === undefined ? undefined : `${percent()}%`,
    openviking: () => connection() === "ok" ? "OV ✓" : connection() === "error" ? "OV unavailable"
      : connection() === "disabled" ? "OV off" : recall() ? "OV" : undefined,
  }
  const visible = createMemo(() => props.fields.filter((field) => values[field]()))
  const separator = (field: FooterField, index: number) => {
    const previous = visible()[index - 1]
    if (previous === undefined) return ""
    if (previous === "model" && field === "effort") return " · "
    if (previous === "tokens" && field === "context") return " "
    return " │ "
  }

  return (
    <box flexDirection="row" paddingLeft={props.inset} marginBottom={props.gap} visible={visible().length > 0} flexShrink={0} width="100%">
      <For each={visible()}>{(field, index) => (
        <text fg={theme().text.muted} wrapMode="none" truncate flexShrink={field === "model" || field === "directory" ? 1 : 0} minWidth={0}>
          {separator(field, index())}
          <Show when={field === "context"} fallback={
            <span style={{ fg: field === "openviking" && connection() === "ok" ? theme().text.feedback.success.base : theme().text.muted }}>
              {values[field]()}
            </span>
          }>
            <span style={{ bg: barColor() }}>{" ".repeat(filled())}</span>
            <span style={{ bg: theme().background.raised.base }}>{" ".repeat(barLength() - filled())}</span>
            {" "}<span style={{ fg: barColor() }}>{values.context()}</span>
          </Show>
          {field === "openviking" && recall() ? ` · ${recall()} saved ${recall() === 1 ? "turn" : "turns"}` : ""}
        </text>
      )}</For>
    </box>
  )
}
