import { describe, expect, test } from "bun:test"
import { contextBarFill, contextLevel, busyCounts, busyLabel, busyTab, cacheHitPercent, cacheShare, contextUsage, formatCount, subagentCost, usageLine } from "../src/format"
import { type Credential, oauthFor, parseChatGPTUsage, parseClaudeUsage } from "../src/limits"

describe("formatCount", () => {
  test("shortens thousands and millions", () => {
    expect(formatCount(999)).toBe("999")
    expect(formatCount(1000)).toBe("1k")
    expect(formatCount(14_900)).toBe("14.9k")
    expect(formatCount(999_949)).toBe("999.9k")
    expect(formatCount(999_950)).toBe("1M")
    expect(formatCount(1_250_000)).toBe("1.3M")
  })
})

describe("contextUsage", () => {
  const tokens = (output: number) => ({ input: 10_000, output, reasoning: 400, cache: { read: 4000, write: 500 } })
  const models = [{ id: "claude-x", providerID: "anthropic", limit: { context: 200_000 } }]
  const reply = (id: string, output: number, model = { providerID: "anthropic", id: "claude-x" }) => ({
    id,
    type: "assistant",
    model,
    tokens: tokens(output),
  })

  test("uses the latest reply with token counts", () => {
    const usage = contextUsage([reply("a1", 100), { id: "u1", type: "user" }, reply("a2", 600)], models)
    expect(usage).toEqual({ tokens: 15_500, percent: 8, providerID: "anthropic", cacheHitPercent: 28, coldStart: false })
  })

  test("leaves out the percentage for an unknown model", () => {
    const usage = contextUsage([reply("a1", 100, { providerID: "x", id: "y" })], models)
    expect(usage?.percent).toBeUndefined()
  })

  test("starts over after a compaction and stops at a reverted message", () => {
    const messages = [reply("a1", 100), { id: "c1", type: "compaction", status: "completed" }, { id: "u1", type: "user" }]
    expect(contextUsage(messages, models)).toBeUndefined()
    expect(contextUsage([reply("a1", 100), { id: "u1", type: "user" }, reply("a2", 600)], models, "u1")?.tokens).toBe(15_000)
  })

  test("is undefined before any reply", () => {
    expect(contextUsage([{ id: "u1", type: "user" }], models)).toBeUndefined()
  })

  test("leaves out the cache share for a provider that hasn't cached", () => {
    const plain = { ...reply("a1", 100), tokens: { input: 10_000, output: 100, reasoning: 0, cache: { read: 0, write: 0 } } }
    expect(contextUsage([plain], models)).toMatchObject({ cacheHitPercent: undefined, coldStart: false })
  })

  test("marks a cold start when the cache was written but not read", () => {
    const cold = { ...reply("a1", 100), tokens: { input: 1000, output: 100, reasoning: 0, cache: { read: 0, write: 9000 } } }
    expect(contextUsage([cold], models)).toMatchObject({ cacheHitPercent: 0, coldStart: true })
  })
})

describe("cacheHitPercent", () => {
  test("keeps a decimal just under 100%", () => {
    expect(cacheHitPercent({ input: 1, cache: { read: 999, write: 0 } })).toBe(99.9)
    expect(cacheHitPercent({ input: 0, cache: { read: 10, write: 0 } })).toBe(100)
    expect(cacheHitPercent({ input: 0, cache: { read: 0, write: 0 } })).toBeUndefined()
  })
})

describe("subagentCost and cacheShare", () => {
  test("subagent spend is the total less the session's own, and none for a subagent", () => {
    expect(subagentCost(1.5, { cost: 1 })).toBe(0.5)
    expect(subagentCost(1.5, {})).toBe(1.5)
    expect(subagentCost(1.5, { parentID: "root", cost: 0.2 })).toBe(0)
    expect(subagentCost(1, { cost: 2 })).toBe(0)
    expect(subagentCost(1, undefined)).toBe(0)
  })

  test("no cache share on a cold start", () => {
    expect(cacheShare({ cacheHitPercent: 84, coldStart: false })).toBe(84)
    expect(cacheShare({ cacheHitPercent: 0, coldStart: true })).toBeUndefined()
    expect(cacheShare(undefined)).toBeUndefined()
  })
})

describe("busyCounts", () => {
  const parents: Record<string, string> = { child: "root", grandchild: "child", idle: "root" }
  const base = {
    sessionID: "root",
    family: ["root", "child", "grandchild", "idle"],
    status: (id: string) => (id === "child" ? "running" : "idle"),
    parentOf: (id: string) => parents[id],
    shells: 1,
  }

  test("counts the session's own jobs, running subagents, and subagents that own a job", () => {
    const jobs = [
      { kind: "codemode", sessionID: "root" },
      { kind: "image", sessionID: "root" },
      { kind: "image", sessionID: "root" },
      { kind: "video", sessionID: "child" },
      { kind: "subagent", sessionID: "root", childSessionID: "idle" },
    ]
    const counts = busyCounts({ ...base, jobs })
    expect(counts).toEqual({ scripts: 1, images: 2, videos: 0, subagents: 2, shells: 1 })
    expect(busyLabel(counts)).toBe("1 script · 2 images · 2 subagents · 1 shell")
    expect(busyTab(counts)).toBe("subagents")
  })

  test("opens the jobs tab when only jobs run", () => {
    const counts = busyCounts({ ...base, status: () => "idle", shells: 0, jobs: [{ kind: "video", sessionID: "root" }] })
    expect(busyLabel(counts)).toBe("1 video")
    expect(busyTab(counts)).toBe("jobs")
  })
})

describe("oauthFor", () => {
  const login = (integrationID: string, value: Credential["value"], active = true): Credential => ({
    integrationID,
    active,
    value,
  })

  test("picks the provider's active subscription login", () => {
    const credentials = [
      login("openai", { type: "oauth", access: "old", expires: 1 }, false),
      login("openai", { type: "oauth", access: "tok", expires: 5, metadata: { accountID: "acct" } }),
      login("anthropic", { type: "oauth", access: "other" }),
    ]
    expect(oauthFor("openai", credentials)).toEqual({ type: "oauth", access: "tok", expires: 5, accountId: "acct" })
  })

  test("ignores API keys", () => {
    expect(oauthFor("anthropic", [login("anthropic", { type: "key" })])).toBeUndefined()
  })
})

describe("usageLine", () => {
  test("joins what's known with bars", () => {
    expect(usageLine({ tokens: 14_900, percent: 25, limits: { fiveHour: 48.4, sevenDay: 6 } })).toBe(
      "14.9k | ctx 25% | 5h: 48% | 7d: 6%",
    )
    expect(usageLine({ tokens: 14_900, percent: 25 })).toBe("14.9k | ctx 25%")
    expect(usageLine({ tokens: 532, cost: "$0.12", limits: { sevenDay: 6 } })).toBe("532 | $0.12 | 7d: 6%")
  })

  test("drops the least useful parts to fit", () => {
    const input = { tokens: 14_900, percent: 25, cost: "$0.12", limits: { fiveHour: 48, sevenDay: 6 } }
    expect(usageLine(input, 100)).toBe("14.9k | ctx 25% | $0.12 | 5h: 48% | 7d: 6%")
    expect(usageLine(input, 34)).toBe("ctx 25% | $0.12 | 5h: 48% | 7d: 6%")
    expect(usageLine(input, 30)).toBe("ctx 25% | 5h: 48% | 7d: 6%")
    expect(usageLine(input, 17)).toBe("5h: 48% | 7d: 6%")
    expect(usageLine(input, 7)).toBe("5h: 48%")
    expect(usageLine(input, 3)).toBe("")
  })

  test("sheds the cache share and subagent spend before anything else", () => {
    const input = { tokens: 14_900, percent: 25, cache: 84, cost: "$0.12", subagentCost: "$0.03" }
    expect(usageLine(input)).toBe("14.9k | ctx 25% | 84% cache | $0.12 | $0.03 sub")
    expect(usageLine(input, 40)).toBe("14.9k | ctx 25% | $0.12 | $0.03 sub")
    expect(usageLine(input, 25)).toBe("14.9k | ctx 25% | $0.12")
  })
})

describe("parseChatGPTUsage", () => {
  test("tells the windows apart by length", () => {
    const body = {
      rate_limit: {
        primary_window: { used_percent: 48, limit_window_seconds: 18_000 },
        secondary_window: { used_percent: 6, limit_window_seconds: 604_800 },
      },
    }
    expect(parseChatGPTUsage(body)).toEqual({ fiveHour: 48, sevenDay: 6 })
  })

  test("ignores windows it doesn't recognize", () => {
    expect(parseChatGPTUsage({ rate_limit: { primary_window: { used_percent: 5, limit_window_seconds: 60 } } })).toEqual({})
    expect(parseChatGPTUsage(null)).toEqual({})
  })

  test("reads when each window resets", () => {
    const body = {
      rate_limit: {
        primary_window: { used_percent: 48, limit_window_seconds: 18_000, reset_at: 1_800_000_000 },
        secondary_window: { used_percent: 6, limit_window_seconds: 604_800, reset_after_seconds: 60 },
      },
    }
    expect(parseChatGPTUsage(body, 1_000)).toEqual({
      fiveHour: 48,
      sevenDay: 6,
      fiveHourResets: 1_800_000_000_000,
      sevenDayResets: 61_000,
    })
  })
})

describe("parseClaudeUsage", () => {
  test("reads the five-hour and seven-day utilization", () => {
    expect(parseClaudeUsage({ five_hour: { utilization: 48 }, seven_day: { utilization: 6 } })).toEqual({
      fiveHour: 48,
      sevenDay: 6,
    })
    expect(parseClaudeUsage({ five_hour: null, seven_day: { utilization: 6 } })).toEqual({ sevenDay: 6 })
    expect(parseClaudeUsage({})).toEqual({})
  })

  test("reads when each window resets", () => {
    const body = { five_hour: { utilization: 48, resets_at: "2026-10-27T15:00:00Z" }, seven_day: { utilization: 6 } }
    expect(parseClaudeUsage(body)).toEqual({ fiveHour: 48, sevenDay: 6, fiveHourResets: Date.parse("2026-10-27T15:00:00Z") })
  })
})

describe("context bar", () => {
  test("levels and fill", () => {
    expect([0, 49, 50, 64, 65, 79, 80, 120].map(contextLevel)).toEqual(["low", "low", "medium", "medium", "high", "high", "full", "full"])
    expect(contextBarFill(55, 10)).toBe(5)
    expect(contextBarFill(undefined, 10)).toBe(0)
    expect(contextBarFill(150, 5)).toBe(5)
  })
})
