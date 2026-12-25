/** The graphics cards, from made-up outputs and made-up programs. Every name and size is made up. */
import { spawnSync } from "node:child_process"
import { writeFileSync } from "node:fs"
import { join } from "node:path"

import { Option } from "functype"
import { afterEach, describe, expect, it, vi } from "vitest"

import { cardsIn, GPU_EVERY_MS, GPU_REST_MS, gpuReader, type GpuSource, NVIDIA_SMI, type Run, runFor } from "../src/gpu"
import { temp } from "./fixture"

const AT = 1_798_000_000_000
const MIB = 1024 ** 2
const ONE = "Acme Loom 70, 16000, 4000, 7\n"
const whyOf = (text: string) =>
  cardsIn(text).fold(
    (e) => e.message,
    () => "taken",
  )

describe("what nvidia-smi prints", () => {
  it("is one card a line", () => {
    const card = { name: "Acme Loom 70", memoryTotalBytes: 16_000 * MIB, memoryUsedBytes: 4000 * MIB, busyPercent: 7 }
    expect(cardsIn(ONE).orThrow()).toEqual([{ ...card, missing: {} }])
    expect(cardsIn(`${ONE}Acme, Inc. Loom, 8000, 0, 100\r\n`).orThrow()[1]).toMatchObject({
      ...{ name: "Acme, Inc. Loom", memoryUsedBytes: 0, busyPercent: 100 },
    })
  })
  it("gives null with a reason for what the driver doesn't say", () => {
    const why = "the driver doesn't give it"
    expect(cardsIn("[N/A], [N/A], [Not Supported], [N/A]\n").orThrow()).toEqual([
      {
        ...{ name: null, memoryTotalBytes: null, memoryUsedBytes: null, busyPercent: null },
        missing: { name: why, memoryTotalBytes: why, memoryUsedBytes: why, busyPercent: why },
      },
    ])
  })
  it("is refused when it can't be true, or can't be read", () => {
    expect(whyOf("")).toBe("nvidia-smi listed no card")
    expect(whyOf(ONE.repeat(8))).toBe("taken")
    expect(whyOf(ONE.repeat(9))).toBe("it has over 8 cards, and no more are read")
    expect(whyOf("16000, 4000, 7")).toBe("nvidia-smi gave a line that can't be read")
    expect(whyOf("Acme, 16000 MiB, 4000, 7")).toBe("nvidia-smi gave no number for the memory of a card")
    expect(whyOf("Acme, 16000, -1, 7")).toBe("nvidia-smi gave no number for the memory in use")
    expect(whyOf("Acme, 16000, 4000, ")).toBe("nvidia-smi gave no number for how busy a card is")
    expect(whyOf("Acme, 16000, 4000, 101")).toBe("nvidia-smi gave a card that is over 100% busy")
    expect(whyOf("Acme, 16000, 16001, 7")).toBe("nvidia-smi gave a card with more memory in use than there is")
  })
})

/** A run that has ended, whatever it said. */
const ranTo = (said: Promise<string>): Run => ({ said, ended: Promise.resolve() })
/** A program that answers when the test says so. */
const program = (more: Partial<GpuSource> = {}) => {
  const run = vi.fn<GpuSource["run"]>(() => ranTo(Promise.resolve(ONE)))
  return { run, reader: gpuReader({ platform: "linux", canRun: () => true, run, ...more }) }
}
const failing = (e: object) =>
  vi.fn<GpuSource["run"]>(() => ranTo(Promise.reject(Object.assign(new Error("/made/up"), e))))

describe("the reader", () => {
  it("never waits, and gives the last answer with its own time", async () => {
    const answers: Array<(text: string) => void> = []
    const run = vi.fn<GpuSource["run"]>(() => ranTo(new Promise((done) => answers.push(done))))
    const { reader } = program({ run })
    expect(reader.last(AT).isNone()).toBe(true)
    // It is still asking an hour later, so it doesn't ask again.
    expect(reader.last(AT + 3_600_000).isNone()).toBe(true)
    expect(run).toHaveBeenCalledTimes(1)
    answers[0]!(ONE)
    await vi.waitUntil(() => reader.last(AT + 1).isSome())
    expect(reader.last(AT + 9000).orThrow().at).toBe(AT)
    expect(run).toHaveBeenCalledTimes(1)
  })
  it("asks at most once every 10 seconds", async () => {
    const { run, reader } = program()
    await reader.next(AT)
    await reader.next(AT + GPU_EVERY_MS - 200)
    expect(run).toHaveBeenCalledTimes(1)
    expect((await reader.next(AT + GPU_EVERY_MS)).at).toBe(AT + GPU_EVERY_MS)
    expect(run).toHaveBeenCalledTimes(2)
  })
  it("waits 5 minutes after 3 failures in a row, and starts over after a good one", async () => {
    const run = failing({ code: 9 })
    const { reader } = program({ run })
    for (const i of [0, 1, 2]) await reader.next(AT + i * GPU_EVERY_MS)
    const third = AT + 2 * GPU_EVERY_MS
    expect(await reader.next(third + GPU_REST_MS - 200)).toEqual({
      at: third,
      cards: { why: "nvidia-smi could not be asked (exit 9)" },
    })
    expect(run).toHaveBeenCalledTimes(3)
    run.mockReturnValueOnce(ranTo(Promise.resolve(ONE)))
    const back = third + GPU_REST_MS
    expect("value" in (await reader.next(back)).cards).toBe(true)
    await reader.next(back + GPU_EVERY_MS)
    expect(run).toHaveBeenCalledTimes(5)
  })
  it("starts no other while one that was given up has not ended, however often it is asked", async () => {
    const { promise: ended, resolve: end } = Promise.withResolvers<void>()
    const run = vi.fn<GpuSource["run"]>(() => ({
      said: Promise.reject(Object.assign(new Error("late"), { code: "ETIMEDOUT" })),
      ended,
    }))
    const { reader } = program({ run })
    const whys: string[] = []
    for (let i = 0; i < 20; i++) {
      const { cards } = await reader.next(AT + i * GPU_REST_MS)
      whys.push("why" in cards ? cards.why : "read")
    }
    expect(run).toHaveBeenCalledTimes(1)
    expect(whys).toEqual([
      "nvidia-smi could not be asked (ETIMEDOUT)",
      ...Array.from({ length: 19 }, () => "the last nvidia-smi has not ended"),
    ])
    // It counts as a failure, so it still rests.
    await reader.next(AT + 19 * GPU_REST_MS + GPU_EVERY_MS)
    end()
    await ended
    run.mockReturnValueOnce(ranTo(Promise.resolve(ONE)))
    expect("value" in (await reader.next(AT + 20 * GPU_REST_MS)).cards).toBe(true)
    expect(run).toHaveBeenCalledTimes(2)
  })
  it("looks in three places, and never through PATH", async () => {
    const seen: string[] = []
    const { run, reader } = program({
      canRun: (path) => {
        seen.push(path)
        return path === "/usr/lib/wsl/lib/nvidia-smi"
      },
    })
    await reader.next(AT)
    expect(seen).toEqual(["/usr/bin/nvidia-smi", "/usr/local/bin/nvidia-smi", "/usr/lib/wsl/lib/nvidia-smi"])
    expect(run.mock.calls[0]).toEqual([
      NVIDIA_SMI[2],
      ["--query-gpu=name,memory.total,memory.used,utilization.gpu", "--format=csv,noheader,nounits"],
    ])
  })
  it("says why by code alone, and asks nothing where it can't", async () => {
    const whyFrom = async (more: Partial<GpuSource>) => {
      const { cards } = await program(more).reader.next(AT)
      return "why" in cards ? cards.why : "read"
    }
    expect(await whyFrom({ run: failing({ code: "ETIMEDOUT" }) })).toBe("nvidia-smi could not be asked (ETIMEDOUT)")
    expect(await whyFrom({ run: failing({}) })).toBe("nvidia-smi could not be asked (no code)")
    expect(await whyFrom({ canRun: () => false })).toBe("no nvidia-smi was found, and nothing else reads a GPU")
    const mac = program({ platform: "darwin" })
    expect(await mac.reader.next(AT)).toEqual({
      at: AT,
      cards: { why: "a GPU is read on Linux only, and this is darwin" },
    })
    expect(mac.run).not.toHaveBeenCalled()
  })
})

describe("running a program", () => {
  const script = (body: string): string => {
    const path = join(temp(), "program")
    writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o700 })
    return path
  }
  it("gives what it printed, and gets no environment of ours", async () => {
    vi.stubEnv("MADE_UP_SECRET", "hunter")
    expect(await runFor(script('echo "$1 [$MADE_UP_SECRET]"'), ["a"]).said).toBe("a []\n")
  })
  afterEach(() => vi.unstubAllEnvs())
  it("gives up in time, on one that won't stop and has a child that holds its output", async () => {
    const began = Date.now()
    await expect(runFor(script("trap '' TERM\nsleep 5 &\nsleep 5"), [], 200).said).rejects.toMatchObject({
      code: "ETIMEDOUT",
    })
    expect(Date.now() - began).toBeLessThan(2000)
  })
  it("says when it is gone, also when it never started", async () => {
    const gone = runFor("/made/up/program", [])
    await expect(gone.said).rejects.toMatchObject({ code: "ENOENT" })
    await gone.ended
    const slow = runFor(script("exec sleep 5"), [], 100)
    await expect(slow.said).rejects.toMatchObject({ code: "ETIMEDOUT" })
    await slow.ended
  })
  it("fails with the exit code, and on more than 64 KB", async () => {
    await expect(runFor(script("exit 9"), []).said).rejects.toMatchObject({ code: 9 })
    await expect(runFor(script("head -c 70000 /dev/zero"), []).said).rejects.toMatchObject({
      code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
    })
  })
})

it.runIf(spawnSync(NVIDIA_SMI[2]!, ["-L"]).status === 0)("reads the real card here, when there is one", async () => {
  const { cards } = await gpuReader().next(Date.now())
  expect("value" in cards && Option(cards.value[0]!.memoryTotalBytes).exists((n) => n > 0)).toBe(true)
})
