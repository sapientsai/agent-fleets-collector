/**
 * What the graphics cards of this machine say of their memory and how busy they are. It runs one program, `nvidia-smi`, found
 * at a few fixed places and never through `PATH`. NVIDIA on Linux only.
 *
 * - It runs in the background and nobody has to wait for it. The answer is always the last one, with its own time.
 * - It runs at most once every 10 seconds. After 3 failures in a row it leaves the program alone for 5 minutes.
 * - No program, a failure and no answer in time are reasons, and never "this machine has no card".
 */
import { execFile } from "node:child_process"
import { accessSync, constants } from "node:fs"

import { Either, Left, Option, Ref, Right, Try } from "functype"

import { type Got, gotOf } from "./got"
import type { GpuCard } from "./types"

export type GpuReading = {
  /** When the program was started. */
  readonly at: number
  readonly cards: Got<ReadonlyArray<GpuCard>>
}

export const MOST_CARDS = 8
export const GPU_EVERY_MS = 10_000
export const GPU_REST_MS = 5 * 60_000
/** A timer can be this early, and a question once every 10 seconds would then miss every other turn. */
const EARLY_MS = 100
const FAILURES_TO_REST = 3
const LIMIT_MS = 2000
/** The last one is where WSL puts its parent's. */
export const NVIDIA_SMI: ReadonlyArray<string> = [
  "/usr/bin/nvidia-smi",
  "/usr/local/bin/nvidia-smi",
  "/usr/lib/wsl/lib/nvidia-smi",
]
const ASK: ReadonlyArray<string> = [
  "--query-gpu=name,memory.total,memory.used,utilization.gpu",
  "--format=csv,noheader,nounits",
]

const MIB = 1024 ** 2
const UNSAID = /^\[?(?:N\/A|Not Supported|Unknown Error|Insufficient Permissions)\]?$/i
const NOT_GIVEN = "the driver doesn't give it"
type Field = Option<number>
/** None when the driver has no number for it. Left when it is no number and nothing that the driver says instead. */
const numberIn = (what: string, text: string): Either<Error, Field> => {
  if (UNSAID.test(text)) return Right(Option.none<number>())
  const n = Number(text)
  return /^\d+$/.test(text) && Number.isSafeInteger(n * MIB)
    ? Right(Option(n))
    : Left(new Error(`nvidia-smi gave no number for ${what}`))
}
const cardIn = (line: string): Either<Error, GpuCard> => {
  // The name is first, and could have a comma of its own.
  const fields = line.split(",").map((f) => f.trim())
  if (fields.length < 4) return Left(new Error("nvidia-smi gave a line that can't be read"))
  const [total = "", used = "", busy = ""] = fields.slice(-3)
  const name = Option(fields.slice(0, -3).join(", ")).filter((n) => n !== "" && !UNSAID.test(n))
  return numberIn("the memory of a card", total).flatMap((totalMib) =>
    numberIn("the memory in use", used).flatMap((usedMib) =>
      numberIn("how busy a card is", busy).flatMap((percent) => {
        if (percent.exists((p) => p > 100)) return Left(new Error("nvidia-smi gave a card that is over 100% busy"))
        if (totalMib.exists((t) => t === 0 || usedMib.exists((u) => u > t)))
          return Left(new Error("nvidia-smi gave a card with more memory in use than there is"))
        const card = {
          name: name.orNull(),
          memoryTotalBytes: totalMib.map((n) => n * MIB).orNull(),
          memoryUsedBytes: usedMib.map((n) => n * MIB).orNull(),
          busyPercent: percent.orNull(),
        }
        const nulls = Object.entries(card).flatMap(([k, v]) => (v === null ? [[k, NOT_GIVEN] as const] : []))
        return Right({ ...card, missing: Object.fromEntries(nulls) })
      }),
    ),
  )
}
/** What the program printed. Some of the cards would be a wrong sum, so it is all of them or none. */
export const cardsIn = (text: string): Either<Error, ReadonlyArray<GpuCard>> => {
  const lines = text.split("\n").filter((l) => l.trim() !== "")
  if (lines.length === 0) return Left(new Error("nvidia-smi listed no card"))
  if (lines.length > MOST_CARDS) return Left(new Error(`it has over ${MOST_CARDS} cards, and no more are read`))
  return Either.traverse(lines, cardIn)
}

/** One run of a program. */
export type Run = {
  /** What it printed. Fails when it could not be run, gave an error, or took too long. */
  readonly said: Promise<string>
  /** Kept once the program is gone, which can be long after it was given up, or never. It never fails. */
  readonly ended: Promise<void>
}
export type GpuSource = {
  readonly platform: string
  /** Whether this is a program that can be run. */
  readonly canRun: (path: string) => boolean
  readonly run: (path: string, args: ReadonlyArray<string>) => Run
}
/** Our own timer, because a program that hangs in the driver can't be stopped, and Node would wait for it to end. */
export const runFor = (path: string, args: ReadonlyArray<string>, limitMs: number = LIMIT_MS): Run => {
  const { promise: said, resolve: done, reject: fail } = Promise.withResolvers<string>()
  const child = execFile(
    path,
    [...args],
    { encoding: "utf8", maxBuffer: 64 * 1024, killSignal: "SIGKILL", env: { LC_ALL: "C" } },
    (e, out) => {
      clearTimeout(timer)
      if (e === null) done(out)
      else fail(e)
    },
  )
  const timer = setTimeout(() => {
    fail(Object.assign(new Error("no answer in time"), { code: "ETIMEDOUT" }))
    child.kill("SIGKILL")
    child.stdout?.destroy()
    child.stderr?.destroy()
    child.unref()
  }, limitMs)
  const ended = new Promise<void>((gone) => {
    // One that never started has no number, and never says that it ended.
    if (child.pid === undefined) gone()
    else child.once("exit", () => gone())
  })
  return { said, ended }
}
const REAL: GpuSource = {
  platform: process.platform,
  canRun: (path) => Try(() => accessSync(path, constants.X_OK)).isSuccess(),
  run: (path, args) => runFor(path, args),
}
/** The system's own message has the path and the whole command in it, so only its code is told. */
const whyFailed = (e: unknown): Error => {
  const code = Option((e as { readonly code?: unknown } | null)?.code).map((c) =>
    typeof c === "number" ? `exit ${c}` : String(c),
  )
  return new Error(`nvidia-smi could not be asked (${code.getOrElse(() => "no code")})`)
}

export type GpuReader = {
  /** The last answer, and None before the first. It starts the next question when that is due, and never waits. */
  readonly last: (now: number) => Option<GpuReading>
  /** The same, but it waits for the question that it started. */
  readonly next: (now: number) => Promise<GpuReading>
}
type State = {
  readonly reading: Option<GpuReading>
  readonly startedAt: Option<number>
  readonly failures: number
  readonly asking: Option<Promise<GpuReading>>
  /** Also after it was given up. While it is so, no other is started, or a driver that hangs would gather them without end. */
  readonly isRunning: boolean
}
export const gpuReader = (source: GpuSource = REAL): GpuReader => {
  const state = Ref<State>({
    reading: Option.none(),
    startedAt: Option.none(),
    failures: 0,
    asking: Option.none(),
    isRunning: false,
  })
  type Answer = Either<Error, string>
  const answerFrom = (path: string): Promise<Answer> => {
    if (state.get().isRunning) return Promise.resolve(Left(new Error("the last nvidia-smi has not ended")))
    return Try(() => source.run(path, ASK)).fold<Promise<Answer>>(
      (e) => Promise.resolve(Left(whyFailed(e))),
      ({ said, ended }) => {
        state.update((s) => ({ ...s, isRunning: true }))
        void ended.then(() => state.update((s) => ({ ...s, isRunning: false })))
        return said.then(
          (text) => Right(text),
          (e: unknown) => Left(whyFailed(e)),
        )
      },
    )
  }
  const ask = async (at: number): Promise<GpuReading> => {
    const answer = await Option(NVIDIA_SMI.find(source.canRun)).fold<Promise<Answer>>(
      () => Promise.resolve(Left(new Error("no nvidia-smi was found, and nothing else reads a GPU"))),
      answerFrom,
    )
    const reading = { at, cards: gotOf(answer.flatMap(cardsIn)) }
    state.update((s) => ({
      ...{ ...s, reading: Option(reading), asking: Option.none() },
      failures: "why" in reading.cards ? s.failures + 1 : 0,
    }))
    return reading
  }
  const isDue = (now: number): boolean => {
    const { startedAt, failures } = state.get()
    const rest = failures >= FAILURES_TO_REST ? GPU_REST_MS : GPU_EVERY_MS
    // A clock that was set back must not stop it for good.
    return startedAt.fold(
      () => true,
      (at) => Math.abs(now - at) >= rest - EARLY_MS,
    )
  }
  const start = (now: number): void => {
    if (state.get().asking.isSome() || !isDue(now)) return
    state.update((s) => ({ ...s, startedAt: Option(now) }))
    const asking = ask(now)
    state.update((s) => ({ ...s, asking: Option(asking) }))
  }
  const other = (now: number): Option<GpuReading> =>
    Option(source.platform)
      .filter((p) => p !== "linux")
      .map((p) => ({ at: now, cards: { why: `a GPU is read on Linux only, and this is ${p}` } }))
  const last = (now: number): Option<GpuReading> =>
    other(now).orElse(() => {
      const { reading } = state.get()
      start(now)
      return reading
    })
  return {
    last,
    next: (now) => {
      const had = last(now)
      return state
        .get()
        .asking.getOrElse(() =>
          Promise.resolve(had.getOrElse(() => ({ at: now, cards: { why: "no GPU reading yet" } }))),
        )
    },
  }
}
