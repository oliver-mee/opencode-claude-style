const footerFields = ["model", "effort", "directory", "tokens", "context", "openviking"] as const
export type FooterField = typeof footerFields[number]

const claude = {
  banner: true, prompt: true, spinner: true, transcript: true, usage: true,
  suggestions: false, activateTheme: true, sessionStatus: false,
}
const presets = {
  claude,
  minimal: { ...claude, banner: false, spinner: false, transcript: false, activateTheme: false, sessionStatus: true },
}

/** Options are read once at setup; renderers receive only resolved values. */
export function readOptions(raw: unknown) {
  const opts = object(raw)
  const preset = opts.preset === "minimal" ? presets.minimal : presets.claude
  const prompt = object(opts.prompt)
  const layout = object(opts.layout)
  const footer = object(opts.footer)
  const density = layout.density === "comfortable" ? "comfortable" : "compact"
  const gutter = integer(layout.gutter, density === "compact" ? 0 : 2, 8)
  const fields = Array.isArray(footer.fields)
    ? [...new Set(footer.fields.filter((field): field is FooterField => footerFields.includes(field)))]
    : [...footerFields]
  const promptEnabled = flag(prompt.enabled, flag(opts.prompt, preset.prompt))
  const statusLine = typeof opts.statusLine === "string" ? { command: opts.statusLine } : object(opts.statusLine)
  const cursor = prompt.cursorColor
  return {
    banner: flag(opts.banner, preset.banner),
    prompt: promptEnabled,
    spinner: flag(opts.spinner, preset.spinner),
    transcript: flag(opts.transcript, preset.transcript),
    usage: flag(opts.usage, preset.usage),
    suggestions: flag(opts.suggestions, preset.suggestions),
    activateTheme: flag(opts.activateTheme, preset.activateTheme),
    name: typeof opts.name === "string" ? opts.name.trim() || undefined : undefined,
    sessionStatus: promptEnabled && fields.length > 0 && flag(footer.enabled, flag(opts.sessionStatus, preset.sessionStatus)),
    footerFields: fields,
    statusLine: typeof statusLine.command === "string" && statusLine.command.trim()
      ? { command: statusLine.command, padding: integer(statusLine.padding, 0, Infinity) }
      : undefined,
    layout: {
      gutter,
      bottomPadding: density === "compact" ? 0 : 1,
      footerGap: integer(layout.footerGap, density === "compact" ? 0 : 1, 2),
      footerInset: Math.max(0, 2 - gutter),
    },
    promptStyle: {
      marker: typeof prompt.marker === "string" && [...prompt.marker].length === 1 && !/\s|\p{C}/u.test(prompt.marker)
        ? prompt.marker : "❯",
      border: prompt.border === "none" ? "none" : "rules",
      cursorColor: cursor === "terminal" || (typeof cursor === "string" && /^#[0-9a-f]{6}$/i.test(cursor))
        ? cursor : "accent",
    },
  }
}

export type ResolvedOptions = ReturnType<typeof readOptions>

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function flag(value: unknown, fallback: boolean) {
  return typeof value === "boolean" ? value : fallback
}

function integer(value: unknown, fallback: number, max: number) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.min(max, Math.floor(value)) : fallback
}
