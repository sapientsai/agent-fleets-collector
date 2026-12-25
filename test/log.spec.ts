import { afterEach, describe, expect, it, vi } from "vitest"

import { log } from "../src/log"

afterEach(() => vi.restoreAllMocks())

describe("log", () => {
  it("writes one string to stderr at every level, and nothing to stdout", () => {
    const err = vi.spyOn(console, "error").mockReturnValue(undefined)
    const out = (["log", "info", "debug", "warn", "trace"] as const).map((m) =>
      vi.spyOn(console, m).mockReturnValue(undefined),
    )
    ;(["trace", "debug", "info", "warn", "error", "fatal"] as const).forEach((level) => log[level]("100%s done"))
    expect(err.mock.calls).toEqual(Array.from({ length: 6 }, () => ["fleet-collect: 100%s done"]))
    out.forEach((m) => expect(m).not.toHaveBeenCalled())
  })
})
