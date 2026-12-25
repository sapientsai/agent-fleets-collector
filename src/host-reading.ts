/**
 * What one machine says of its own hardware, version 1: `hosts/<host>.json`, written on that machine by `fleet-collect` or by
 * any other program that keeps to this shape. See `README.md`. Pure.
 *
 * - A reading is taken whole or refused whole. A refusal never repeats what is in the file.
 * - Every null has its reason in `missing`.
 */
import { type Either, Left, List, Map, Option, Right, type Wire } from "functype"

import { type Got, valueIn } from "./got"
import { type GpuReading, MOST_CARDS } from "./gpu"
import type { Hardware, Use } from "./hardware"
import type { GpuCard, Missing } from "./types"

export const HOST_READING_VERSION = 1
/** The clocks of two machines are never quite the same. */
export const MOST_AHEAD_MS = 5 * 60_000
export const HOST = /^[a-z0-9][a-z0-9._-]{0,62}$/
const MOST_THREADS = 4096
const MOST_LETTERS = 128
const MOST_REASON = 200

export type HostReading = Wire<{
  readonly hostReadingVersion: typeof HOST_READING_VERSION
  /** Also the name of the file. */
  readonly host: string
  readonly at: number
  readonly collector: { readonly name: string; readonly version: string; readonly platform: string }
  /** Null when it can't tell. */
  readonly guest: boolean | null
  readonly cpu: {
    readonly threads: number
    readonly cores: number | null
    readonly model: string | null
    readonly clockMhz: number | null
    readonly clockBasis: "max" | "reported" | null
    /** With one decimal. */
    readonly busyPercent: number | null
    readonly busyAt: number | null
  } | null
  readonly ram: Use | null
  /** The filesystem of `/`, and no other. */
  readonly disk: Use | null
  /** 1 to 8 cards. In `missing`, a null of the first card is `"gpu.0.busyPercent"`. */
  readonly gpu: { readonly devices: ReadonlyArray<Omit<GpuCard, "missing">> } | null
  readonly missing: Missing
}>

/** What is wrong with a value, if anything, and where. */
type Check = (v: unknown, at: string) => ReadonlyArray<string>
type Fields = Readonly<Record<string, unknown>>
const isObject = (v: unknown): v is Fields => typeof v === "object" && v !== null && !Array.isArray(v)
const checkIf =
  (good: (v: unknown) => boolean, must: string): Check =>
  (v, at) =>
    good(v) ? [] : [`${at} must be ${must}`]
const wordsUpTo = (most: number): Check =>
  checkIf(
    (v) => typeof v === "string" && v.trim() !== "" && v.length <= most && !/[/\\]/.test(v),
    `a text of 1 to ${most} characters, with no slash in it`,
  )
const words = wordsUpTo(MOST_LETTERS)
const isWhole = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0
const whole = checkIf(isWhole, "a whole number, 0 or more")
const isPercent = (v: unknown): boolean => typeof v === "number" && v >= 0 && v <= 100 && Math.round(v * 10) / 10 === v
const PERCENT = "from 0 to 100, with at most one decimal"
const orNull =
  (check: Check): Check =>
  (v, at) =>
    v === null ? [] : check(v, at)
/** Every key must be there, and no other. A key that isn't known is not told, since it can hold anything. */
const object =
  (keys: Readonly<Record<string, Check>>): Check =>
  (v, at) => {
    const name = at === "" ? "the file" : at
    if (!isObject(v)) return [`${name} must be an object`]
    const known = Map(Object.entries(keys))
    const inside = (k: string): string => (at === "" ? k : `${at}.${k}`)
    return [
      ...Object.keys(keys).flatMap((k) => (Object.hasOwn(v, k) ? [] : [`${inside(k)} is not there`])),
      ...Object.entries(v).flatMap(([k, x]) =>
        known.get(k).fold(
          () => [`${name} has a key that version ${HOST_READING_VERSION} doesn't know`],
          (check) => check(x, inside(k)),
        ),
      ),
    ]
  }

const use: Check = object({ usedBytes: whole, totalBytes: whole })
const CPU_NULLS: ReadonlyArray<string> = ["cores", "model", "clockMhz", "clockBasis", "busyPercent", "busyAt"]
/** Every place that may be null, as `missing` names it. */
const NULLS: ReadonlyArray<string> = ["guest", "cpu", "ram", "disk", "gpu", ...CPU_NULLS.map((k) => `cpu.${k}`)]
const CARD_NULLS = ["name", "memoryTotalBytes", "memoryUsedBytes", "busyPercent"] as const
const cardNull = /^gpu\.[0-7]\.(?:name|memoryTotalBytes|memoryUsedBytes|busyPercent)$/
const missing: Check = (v, at) => {
  if (!isObject(v)) return [`${at} must be an object`]
  return Object.entries(v).flatMap(([k, why]) =>
    NULLS.includes(k) || cardNull.test(k)
      ? wordsUpTo(MOST_REASON)(why, `${at}["${k}"]`)
      : [`${at} has a key that version ${HOST_READING_VERSION} doesn't know`],
  )
}
const card = object({
  ...{ name: orNull(words), memoryTotalBytes: orNull(whole), memoryUsedBytes: orNull(whole) },
  busyPercent: orNull(checkIf(isPercent, PERCENT)),
})
const cards: Check = (v, at) =>
  Array.isArray(v) && v.length >= 1 && v.length <= MOST_CARDS
    ? v.flatMap((c, i) => card(c, `${at}[${i}]`))
    : [`${at} must be a list of 1 to ${MOST_CARDS} cards`]
const checkShape = object({
  hostReadingVersion: checkIf((v) => v === HOST_READING_VERSION, String(HOST_READING_VERSION)),
  host: checkIf((v) => typeof v === "string" && HOST.test(v), "a host's name in small letters"),
  at: whole,
  collector: object({ name: words, version: words, platform: words }),
  guest: orNull(checkIf((v) => typeof v === "boolean", "true, false or null")),
  cpu: orNull(
    object({
      threads: checkIf((v) => isWhole(v) && v >= 1 && v <= MOST_THREADS, `a whole number from 1 to ${MOST_THREADS}`),
      ...{ cores: orNull(whole), model: orNull(words), clockMhz: orNull(whole) },
      clockBasis: orNull(checkIf((v) => v === "max" || v === "reported", '"max", "reported" or null')),
      busyPercent: orNull(checkIf(isPercent, PERCENT)),
      busyAt: orNull(whole),
    }),
  ),
  ...{ ram: orNull(use), disk: orNull(use) },
  gpu: orNull(object({ devices: cards })),
  missing,
})

const when = (bad: boolean, why: string): ReadonlyArray<string> => (bad ? [why] : [])
const useFaults = (at: string, u: HostReading["ram"]): ReadonlyArray<string> =>
  u === null
    ? []
    : [
        ...when(u.totalBytes === 0, `${at}.totalBytes must not be 0`),
        ...when(u.usedBytes > u.totalBytes, `${at} has more in use than there is`),
      ]
/** Of each card, too: a card that isn't there can't have a reason. */
const cardFaults = (r: HostReading): ReadonlyArray<string> => {
  const devices = Option(r.gpu).fold<ReadonlyArray<Omit<GpuCard, "missing">>>(
    () => [],
    (g) => g.devices,
  )
  const each = devices.flatMap((d, i) => [
    ...when(d.memoryTotalBytes === 0, `gpu.devices[${i}].memoryTotalBytes must not be 0`),
    ...when(
      Option(d.memoryTotalBytes).exists((total) => Option(d.memoryUsedBytes).exists((used) => used > total)),
      `gpu.devices[${i}] has more in use than there is`,
    ),
    ...CARD_NULLS.filter((k) => d[k] === null && !Object.hasOwn(r.missing, `gpu.${i}.${k}`)).map(
      (k) => `gpu.${i}.${k} is null, and missing has no reason`,
    ),
  ])
  const stray = Object.keys(r.missing).some((k) => cardNull.test(k) && Number(k.charAt(4)) >= devices.length)
  return [...each, ...when(stray, "missing has a reason for a card that is not there")]
}
/** What only shows when the whole reading is seen. */
const checkSense = (r: HostReading, name: string, now: number): ReadonlyArray<string> => {
  const inCpu = Option(r.cpu).map((c): Fields => c)
  const isNull = (key: string): boolean =>
    key.startsWith("cpu.") ? inCpu.exists((c) => c[key.slice(4)] === null) : (r as Fields)[key] === null
  const half = (a: string, b: string): boolean => isNull(`cpu.${a}`) !== isNull(`cpu.${b}`)
  return [
    ...when(r.host !== name, "the host in it is not the one that it is named after"),
    ...when(r.at > now + MOST_AHEAD_MS, "it is from more than 5 minutes ahead of this clock"),
    ...useFaults("ram", r.ram),
    ...useFaults("disk", r.disk),
    ...cardFaults(r),
    ...when(half("clockMhz", "clockBasis"), "cpu.clockMhz and cpu.clockBasis must both be there, or neither"),
    ...when(half("busyPercent", "busyAt"), "cpu.busyPercent and cpu.busyAt must both be there, or neither"),
    ...when(
      Option(r.cpu?.busyAt).exists((at) => at > r.at),
      "cpu.busyAt must not be after at",
    ),
    ...NULLS.filter((k) => isNull(k) && !Object.hasOwn(r.missing, k)).map(
      (k) => `${k} is null, and missing has no reason`,
    ),
  ]
}
/** Goes on only when nothing is wrong. The first fault is told, and how many more there are. */
const passes = (faults: ReadonlyArray<string>): Either<Error, void> =>
  List(faults)
    .headOption()
    .fold<Either<Error, void>>(
      () => Right(undefined),
      (first) => Left(new Error(faults.length === 1 ? first : `${first} (and ${faults.length - 1} more)`)),
    )
/** What was parsed, once all of it was checked. `name` is the file's, without its ending. */
export const hostReadingIn = (v: unknown, name: string, now: number): Either<Error, HostReading> => {
  if (isObject(v) && v.hostReadingVersion !== HOST_READING_VERSION)
    return Left(new Error(`hostReadingVersion is not ${HOST_READING_VERSION}`))
  return passes(checkShape(v, ""))
    .flatMap(() => passes(checkSense(v as HostReading, name, now)))
    .map(() => v as HostReading)
}

const UNTELLABLE = "its name can't be told in a reading"
/** A path tells of its machine, so only its last name is kept. */
const plain = (why: string): string =>
  why
    .replace(/\/(?:[^\s'"/\\]+\/)*([^\s'"/\\]*)/g, (_, last: string) => (last === "" ? "the root" : last))
    .replace(/[/\\]/g, " ")
    .slice(0, MOST_REASON)
/** The cards as the file has them. A name that a reading can't hold is null, with the reason. */
const gpuIn = (reading?: GpuReading): { readonly value: HostReading["gpu"]; readonly missing: Missing } => {
  const none = (why: string) => ({ value: null, missing: { gpu: plain(why) } })
  if (reading === undefined) return none("nobody looked")
  if ("why" in reading.cards) return none(reading.cards.why)
  const all = reading.cards.value.map(({ missing: why, ...c }, i) => {
    const name = Option(c.name).filter((n) => words(n, "").length === 0)
    const reasons = name.fold<Missing>(
      () => ({ name: UNTELLABLE, ...why }),
      () => why,
    )
    return {
      device: { ...c, name: name.orNull() },
      missing: Object.entries(reasons).map(([k, w]) => [`gpu.${i}.${k}`, plain(w)] as const),
    }
  })
  return {
    value: { devices: all.map((c) => c.device) },
    missing: Object.fromEntries(all.flatMap((c) => c.missing)),
  }
}
/** A hardware reading as the file has it. What the file can't hold is null, with the reason. */
export const readingFrom = (h: Hardware, host: string, collector: HostReading["collector"]): HostReading => {
  const cpu = Option(valueIn(h.cpu).orNull()).filter((c) => c.threads <= MOST_THREADS)
  const gpu = gpuIn(h.gpu)
  const got = <T>(key: string, g: Got<T>): Missing => ("why" in g ? { [key]: plain(g.why) } : {})
  const inCpu = cpu.map((c) => {
    const model = valueIn(c.model).filter((m) => words(m, "").length === 0)
    const clock = valueIn(c.clock)
    const busy = valueIn(c.busy).flatMap((b) => Option(b))
    const noBusy = "why" in c.busy ? plain(c.busy.why) : "waiting for a second CPU reading"
    return {
      value: {
        threads: c.threads,
        cores: valueIn(c.cores).orNull(),
        model: model.orNull(),
        clockMhz: clock.map((x) => x.mhz).orNull(),
        clockBasis: clock.map((x) => x.basis).orNull(),
        busyPercent: busy.map((x) => x.percent).orNull(),
        busyAt: busy.map((x) => x.at).orNull(),
      },
      missing: {
        ...got("cpu.cores", c.cores),
        ...model.fold<Missing>(
          () => ({ "cpu.model": UNTELLABLE, ...got("cpu.model", c.model) }),
          () => ({}),
        ),
        ...{ ...got("cpu.clockMhz", c.clock), ...got("cpu.clockBasis", c.clock) },
        ...busy.fold<Missing>(
          () => ({ "cpu.busyPercent": noBusy, "cpu.busyAt": noBusy }),
          () => ({}),
        ),
      },
    }
  })
  return {
    ...{ hostReadingVersion: HOST_READING_VERSION, host, at: h.at, collector },
    guest: valueIn(h.guest).orNull(),
    cpu: inCpu.map((c) => c.value).orNull(),
    ...{ ram: valueIn(h.ram).orNull(), disk: valueIn(h.disk).orNull(), gpu: gpu.value },
    missing: {
      ...got("guest", h.guest),
      ...inCpu.fold<Missing>(
        () => ({ cpu: `it has over ${MOST_THREADS} threads`, ...got("cpu", h.cpu) }),
        (c) => c.missing,
      ),
      ...{ ...got("ram", h.ram), ...got("disk", h.disk), ...gpu.missing },
    },
  }
}
