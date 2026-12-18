import type { Plugin } from "@opencode/plugin/tui"
import { contextUsage, type ModelInfo, type TurnMessage } from "./format"

type Context = Plugin.Context

/** A session's messages, in the shape the turn helpers in format.ts read. */
export function turnMessages(context: Context, sessionID: string) {
  return context.data.session.message.list(sessionID) as ReadonlyArray<TurnMessage>
}

/** Where a session runs, or where OpenCode is working when there's no session. */
export function locationOf(context: Context, sessionID?: string) {
  const session = sessionID ? context.data.session.get(sessionID) : undefined
  return session?.location ?? context.location ?? context.data.location.default()
}

/** A session's usage: its tokens, how full the context is (of how big a window), cache share, and the provider. */
export function sessionUsage(context: Context, sessionID: string | undefined) {
  const session = sessionID ? context.data.session.get(sessionID) : undefined
  if (!sessionID || !session) return
  const models = (context.data.location.model.list(session.location) ?? []) as ReadonlyArray<ModelInfo>
  const usage = contextUsage(context.data.session.message.list(sessionID), models, session.revert?.messageID)
  return usage && { ...usage, location: session.location }
}

/** An agent by the name OpenCode shows for it, matching its id or name in any case. */
export function findAgent(context: Context, name: string | undefined, location = locationOf(context)) {
  const wanted = name?.toLowerCase()
  if (!wanted) return
  return (context.data.location.agent.list(location) ?? []).find(
    (agent) => agent.id.toLowerCase() === wanted || agent.name.toLowerCase() === wanted,
  )
}
