import { expect, test } from "bun:test"
import { fitFooter, readOptions } from "../src/config"

test("legacy options still work and a structured footer can opt out", () => {
  expect(readOptions({ sessionStatus: true }).sessionStatus).toBe(true)
  expect(readOptions({ prompt: false, sessionStatus: true }).sessionStatus).toBe(false)
  expect(readOptions({ sessionStatus: true, footer: { enabled: false } }).sessionStatus).toBe(false)
  expect(readOptions({ statusLine: "echo ready" }).statusLine).toEqual({ command: "echo ready", padding: 0 })
})

test("the narrow footer keeps tokens and context in the configured order", () => {
  const rows = fitFooter(["context", "model", "directory", "tokens", "openviking"], {
    model: "A very long model name", directory: "a-long-directory", context: "      76%", tokens: "380k", openviking: "OV ✓",
  }, 31)
  expect(rows.map(({ field }) => field)).toEqual(["context", "tokens", "openviking"])
})

test("presets can be overridden and footer order is preserved", () => {
  const options = readOptions({
    preset: "minimal",
    spinner: true,
    layout: { density: "comfortable", gutter: 1, footerGap: 0 },
    prompt: { marker: ">", border: "none", cursorColor: "#8272cc" },
    footer: { fields: ["tokens", "model", "unsupported", "tokens"] },
  })
  expect(options.banner).toBe(false)
  expect(options.spinner).toBe(true)
  expect(options.layout).toEqual({ gutter: 1, bottomPadding: 1, footerGap: 0, footerInset: 1 })
  expect(options.promptStyle).toEqual({ marker: ">", border: "none", cursorColor: "#8272cc" })
  expect(options.footerFields).toEqual(["tokens", "model"])
})

test("cost is opt-in in the session status line", () => {
  expect(readOptions({}).footerFields).not.toContain("cost")
  expect(readOptions({ footer: { fields: ["model", "cost"] } }).footerFields).toEqual(["model", "cost"])
})
