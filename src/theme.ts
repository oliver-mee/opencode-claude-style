import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { createHash } from "node:crypto"
import { isDeepStrictEqual } from "node:util"
import { debug } from "./tree"

export const THEME = "claude-code"
export const SESSION_THEME = "claude-code-session"

const bundled = path.join(import.meta.dirname, "..", "themes", `${THEME}.json`)

/** OpenCode's global config directory: $XDG_CONFIG_HOME/opencode, or ~/.config/opencode. */
export function configDir() {
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "opencode")
}

function readJson(file: string): unknown {
  try {
    return JSON.parse(readFileSync(file, "utf8"))
  } catch {
    return undefined
  }
}

function writeAtomic(file: string, text: string) {
  mkdirSync(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, text)
  renameSync(tmp, file)
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex")

/**
 * Copy the bundled theme into OpenCode's themes folder, where OpenCode looks for
 * custom themes (plugins can't register them directly). Update older bundled
 * copies while leaving user-edited themes alone. Returns whether a file was written.
 *
 * A `<theme>.json.sha256` file beside each copy records what was last written, so
 * a copy nobody has edited since follows the bundled theme when it changes.
 */
export function installTheme(options: { activate: boolean; opaque?: boolean }, dir = configDir()) {
  try {
    const target = path.join(dir, "themes", `${options.opaque ? SESSION_THEME : THEME}.json`)
    const existing = existsSync(target) ? readJson(target) : undefined
    const fresh = existing === undefined && !existsSync(target)
    const legacy = !!existing && typeof existing === "object" && "theme" in existing && !("base" in existing)
    let text = readFileSync(bundled, "utf8")
    let oldSessionTheme = false
    if (options.opaque) {
      // OpenTUI's translucent modal backdrop needs a canvas color to blend with.
      const theme = JSON.parse(text)
      theme.base.background.base = "#1E1E1E"
      theme.light.background.base = "#F7F7F2"
      oldSessionTheme = isDeepStrictEqual(existing, theme)
      theme.light.background.base = "#F9F8F5"
      oldSessionTheme ||= isDeepStrictEqual(existing, theme)
      // Use quiet row fills, with a stronger but text-safe tint on changed words.
      for (const [diff, colors] of [
        [theme.base.diff, { rows: ["#253329", "#38282D"], words: ["#365741", "#633D48"] }],
        [theme.light.diff, { rows: ["#E9F0E7", "#F4E7E8"], words: ["#C8DECA", "#EAC5CA"] }],
      ]) {
        const [added, removed] = colors.rows
        diff.background = { ...diff.background, added, removed }
        diff.lineNumber.background = { added, removed }
        diff.highlight = { added: colors.words[0], removed: colors.words[1] }
      }
      text = JSON.stringify(theme, null, 2) + "\n"
    }
    const stamp = `${target}.sha256`
    const current = existsSync(target) ? readFileSync(target, "utf8") : undefined
    const ours = current !== undefined && existsSync(stamp) && readFileSync(stamp, "utf8").trim() === digest(current)
    if (current === text) {
      if (!ours) writeAtomic(stamp, digest(text) + "\n")
      return false
    }
    if (!fresh && !legacy && !oldSessionTheme && !ours) return false
    writeAtomic(target, text)
    writeAtomic(stamp, digest(text) + "\n")
    if (fresh && options.activate && !options.opaque) activate(dir)
    // OpenCode reads its themes folder at startup and again on SIGUSR2, so the
    // theme is available right away. Without a handler SIGUSR2 would end the
    // process, so only send it when OpenCode is listening.
    if (process.listenerCount("SIGUSR2") > 0) process.kill(process.pid, "SIGUSR2")
    return true
  } catch (error) {
    // console output would draw over the TUI; the debug log is the place for it.
    debug("couldn't install the theme", error)
    return false
  }
}

/**
 * Pick the theme in cli.json, as OpenCode's own theme picker would, unless a theme
 * is already chosen there or in OPENCODE_CLI_CONFIG_CONTENT. A cli.json that isn't
 * plain JSON (comments, say) is left alone.
 */
export function activate(dir = configDir()) {
  const inline = process.env.OPENCODE_CLI_CONFIG_CONTENT
  if (inline && (readInline(inline) as { theme?: { name?: string } } | undefined)?.theme?.name) return false
  const file = path.join(dir, "cli.json")
  const config = existsSync(file) ? readJson(file) : { $schema: "https://opencode.ai/v2/cli.json" }
  if (!config || typeof config !== "object" || Array.isArray(config)) return false
  const current = (config as { theme?: unknown }).theme
  if (current !== undefined && (typeof current !== "object" || (current as { name?: unknown }).name !== undefined)) {
    return false
  }
  const next = { ...config, theme: { ...(current as object | undefined), name: THEME } }
  writeAtomic(file, JSON.stringify(next, null, 2) + "\n")
  return true
}

/**
 * An OpenCode CLI setting as it takes effect: from OPENCODE_CLI_CONFIG_CONTENT,
 * which is merged over cli.json, else from cli.json. Undefined if neither sets it.
 */
export function readCliSetting(pick: (config: Record<string, unknown>) => unknown, dir = configDir()) {
  const from = (config: unknown) => (config && typeof config === "object" ? pick(config as Record<string, unknown>) : undefined)
  const inline = process.env.OPENCODE_CLI_CONFIG_CONTENT
  const fromInline = inline ? from(readInline(inline)) : undefined
  if (fromInline != null) return fromInline
  const file = path.join(dir, "cli.json")
  return from(existsSync(file) ? readJson(file) : undefined) ?? undefined
}

const section = (config: Record<string, unknown>, key: string) => config[key] as Record<string, unknown> | undefined

/** Whether cli.json or OPENCODE_CLI_CONFIG_CONTENT sets the transcript's verbosity. */
export function verbositySet(dir = configDir()) {
  return readCliSetting((config) => section(config, "session")?.verbosity, dir) !== undefined
}

/** Whether OpenCode's `prompt.hints` setting (Settings → Input → Shortcut hints) allows the hints under the prompt. */
export function promptHints(dir = configDir()) {
  return readCliSetting((config) => section(config, "prompt")?.hints, dir) !== false
}

/** When cli.json last changed, to re-read settings only after an edit. */
export function cliConfigStamp(dir = configDir()) {
  try {
    return statSync(path.join(dir, "cli.json")).mtimeMs
  } catch {
    return 0
  }
}

function readInline(text: string) {
  try {
    return JSON.parse(text) as unknown
  } catch {
    return undefined
  }
}
