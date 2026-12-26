/**
 * How full this machine's memory and disk are, which processor it has, and how busy that is. It opens files in `/proc` and
 * `/sys` and asks about one filesystem, and it runs no program. Linux only.
 *
 * - A guest system, such as WSL, sees only what its parent lends it. So a reading always says whether it was taken in one.
 * - How busy a processor is takes two readings, so only a reader that is asked again can say.
 * - Nothing here throws. What could not be read has its reason.
 */
import { readFileSync, statfsSync, statSync } from "node:fs"
import { hostname } from "node:os"

import { type Either, Left, None, Option, Ref, Right, Set, Try, type Wire } from "functype"

import { attempt, type Got, tried, valueIn } from "./got"
import type { GpuReading } from "./gpu"
import { codeOf } from "./host-file"
import { IN_MEMORY } from "./memory-backed"

export type Use = { readonly usedBytes: number; readonly totalBytes: number }
/** "max" is the top speed. "reported" is what the kernel says of it, which can be its base speed or its speed just then. */
export type Clock = { readonly mhz: number; readonly basis: "max" | "reported" }
/** The share of all threads' time that was spent on work, up to `at`. */
export type Busy = { readonly percent: number; readonly at: number }
export type Cpu = Wire<{
  readonly threads: number
  readonly cores: Got<number>
  readonly model: Got<string>
  readonly clock: Got<Clock>
  /** Null while there is only one reading to go by. */
  readonly busy: Got<Busy | null>
}>
export type Hardware = {
  readonly at: number
  /** Which machine this is, by its own name in small letters. */
  readonly host: string
  /** Whether it runs inside another machine. When nobody can tell, nothing else is read. */
  readonly guest: Got<boolean>
  readonly cpu: Got<Cpu>
  readonly ram: Got<Use>
  /** One filesystem: the one that `/` is on, or the one that the reader was told to ask about. */
  readonly disk: Got<Use>
  /** Nothing here reads it, because that takes a program. Whoever asks for both puts it in. */
  readonly gpu?: GpuReading
}

export type HardwareSource = {
  readonly platform: string
  readonly host: () => string
  readonly text: (path: string) => string
  /** What `statfs` says of a path, and the kind of filesystem when it is in memory. Throws when the path is not there. */
  readonly root: (path: string) => Wire<{
    readonly blocks: number
    readonly bfree: number
    readonly bsize: number
    readonly memory: string | null
    /** Whether the path is on the same device as `/`. Left out, it counts as so. For `/` itself nobody asks. */
    readonly isOnRoot?: boolean
  }>
}
/** What is measured when nobody names another path. */
export const ROOT = "/"
const REAL: HardwareSource = {
  platform: process.platform,
  host: () => hostname().toLowerCase(),
  text: (path) => readFileSync(path, "utf8"),
  root: (path) => {
    const { blocks, bfree, bsize, type } = statfsSync(path)
    const isOnRoot = path === ROOT || statSync(path).dev === statSync(ROOT).dev
    return { blocks, bfree, bsize, memory: IN_MEMORY.get(type).orNull(), isOnRoot }
  },
}

/** WSL names itself in the kernel's release. On x86, any other virtual machine shows as a processor flag. */
const isGuest = (text: HardwareSource["text"]): boolean =>
  /microsoft|wsl/i.test(text("/proc/sys/kernel/osrelease")) || /^flags\s*:.*\bhypervisor\b/m.test(text("/proc/cpuinfo"))

/** Left when no disk or memory could be like that. */
export const useOf = (usedBytes: number, totalBytes: number): Either<Error, Use> => {
  const fits = [usedBytes, totalBytes].every(Number.isSafeInteger) && usedBytes >= 0 && usedBytes <= totalBytes
  return !fits || totalBytes === 0
    ? Left(new Error(`${usedBytes} of ${totalBytes} bytes in use makes no sense`))
    : Right({ usedBytes, totalBytes })
}
/** Memory that is not available. Caches can be given back, so they don't count as used. */
const ramIn = (meminfo: string): Either<Error, Use> => {
  const bytes = (name: string): Either<Error, number> =>
    Option(new RegExp(`^${name}:\\s+(\\d+) kB$`, "m").exec(meminfo)?.[1])
      .map((kb) => Number(kb) * 1024)
      .toEither(() => new Error(`/proc/meminfo has no ${name}`))
  return bytes("MemTotal").flatMap((total) => bytes("MemAvailable").flatMap((free) => useOf(total - free, total)))
}
type Asked = ReturnType<HardwareSource["root"]>
const diskIn = (what: string, { blocks, bfree, bsize, memory }: Asked): Either<Error, Use> =>
  memory === null
    ? useOf((blocks - bfree) * bsize, blocks * bsize)
    : Left(new Error(`${what} is on ${memory}, which is memory and not disk`))

/** What a reason calls the path that the owner gave. The path itself is never in one: it can be too long, or hold odd signs. */
const GIVEN = "the path given for the disk"
/**
 * What `ask` says of a path that the owner gave, once that is known to be on a filesystem of its own. A pool that is not mounted
 * leaves an empty folder on the system's own disk, and that disk must not be told as the pool.
 */
export const askedOf = <T>(ask: () => T, isOnRoot: (asked: T) => boolean): Either<Error, T> =>
  Try(ask)
    .toEither(
      (e) => new Error(codeOf(e) === "ENOENT" ? `${GIVEN} is not there` : `${GIVEN} can't be read (${codeOf(e)})`),
    )
    .flatMap((asked) =>
      isOnRoot(asked)
        ? Left<Error, T>(new Error(`${GIVEN} is on the system's own disk, so what belongs there may not be mounted`))
        : Right<Error, T>(asked),
    )
const diskAt = (path: string, root: HardwareSource["root"]): Either<Error, Use> =>
  path === ROOT
    ? diskIn(ROOT, root(ROOT))
    : askedOf(
        () => root(path),
        ({ isOnRoot }) => isOnRoot !== false,
      ).flatMap((asked) => diskIn(GIVEN, asked))

/** Every value of a field, one for each processor that has it. */
const fieldsIn = (cpuinfo: string, name: string): ReadonlyArray<string> =>
  [...cpuinfo.matchAll(new RegExp(`^${name}[ \\t]*:(.*)$`, "gm"))].map((m) => m[1]!.trim())
const MAX_FREQ = "/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq"
/** The first processor's. Many machines, and most guests, don't give a top speed. */
const clockIn = (cpuinfo: string, text: HardwareSource["text"]): Either<Error, Clock> => {
  const top = valueIn(attempt(() => Number(text(MAX_FREQ))))
    .filter((khz) => khz > 0)
    .map((khz): Clock => ({ mhz: Math.round(khz / 1000), basis: "max" }))
  const mhz = Math.round(Number(fieldsIn(cpuinfo, "cpu MHz")[0]))
  const reported = Option(mhz)
    .filter((n) => n > 0)
    .map((n): Clock => ({ mhz: n, basis: "reported" }))
  return top.orElse(() => reported).toEither(() => new Error("the system gives no speed for it"))
}
/** The threads that share a core with this one, as the kernel lists them. The second name is the older one. */
const siblingsOf = (thread: string, text: HardwareSource["text"]): Option<string> => {
  const said = (name: string): Option<string> =>
    valueIn(attempt(() => text(`/sys/devices/system/cpu/cpu${thread}/topology/${name}`).trim())).filter((s) => s !== "")
  return said("core_cpus_list").orElse(() => said("thread_siblings_list"))
}
/** For processors that cpuinfo gives no cores for, such as ARM ones. None when even one thread can't be placed. */
const coresInSys = (cpuinfo: string, text: HardwareSource["text"]): Option<number> => {
  const threads = fieldsIn(cpuinfo, "processor")
  const cores = threads.flatMap((n) => siblingsOf(n, text).toArray())
  return Option(Set(cores).size).filter(() => cores.length === threads.length)
}
const coresIn = (cpuinfo: string, threads: number): Either<Error, number> => {
  const [sockets, cores] = [fieldsIn(cpuinfo, "physical id"), fieldsIn(cpuinfo, "core id")]
  if (sockets.length !== threads || cores.length !== threads)
    return Left(new Error("/proc/cpuinfo doesn't say which core each thread is on"))
  return Right(Set(cores.map((core, i) => `${sockets[i]}:${core}`)).size)
}
/** The board's name, on machines that have a device tree. It ends in a NUL. */
const boardIn = (text: HardwareSource["text"]): Option<string> =>
  valueIn(attempt(() => text("/proc/device-tree/model")))
    .map((name) => name.replace(/\0+$/, "").replace(/\s+/g, " ").trim())
    .filter((name) => name !== "")
const chipIn = (cpuinfo: string, text: HardwareSource["text"]): Either<Error, Omit<Cpu, "busy">> => {
  const threads = fieldsIn(cpuinfo, "processor").length
  if (threads === 0) return Left(new Error("/proc/cpuinfo lists no processor"))
  return Right({
    threads,
    cores: tried(() =>
      coresIn(cpuinfo, threads).fold<Either<Error, number>>(
        (why) => coresInSys(cpuinfo, text).toEither(why),
        (cores) => Right(cores),
      ),
    ),
    model: tried(() =>
      Option(fieldsIn(cpuinfo, "model name").at(0))
        .map((model) => model.replace(/\s+/g, " "))
        .filter((model) => model !== "")
        .orElse(() => boardIn(text))
        .toEither(() => new Error("/proc/cpuinfo has no model name")),
    ),
    clock: tried(() => clockIn(cpuinfo, text)),
  })
}

/** Time counted since the machine started, over all its processors, in any one unit. */
export type Ticks = { readonly total: number; readonly idle: number }
type Counted = Ticks & { readonly at: number }
const ticksIn = (stat: string): Either<Error, Ticks> => {
  // user, nice, system, idle, iowait, irq, softirq, steal. After them comes guest time, which user and nice hold already.
  const fields = (/^cpu +(.*)$/m.exec(stat)?.[1] ?? "").trim().split(/\s+/).slice(0, 8).map(Number)
  if (fields.length < 5 || !fields.every(Number.isSafeInteger))
    return Left(new Error("/proc/stat has no count of processor time"))
  return Right({ total: fields.reduce((a, b) => a + b, 0), idle: fields[3]! + fields[4]! })
}
/** Two readings closer than this hold too few ticks to compare. */
const LEAST_GAP_MS = 250
/** Over a longer gap it would be an average of the past, and not how busy it is now. */
const MOST_GAP_MS = 60_000
/** None when these two can't be compared: the counters or the clock went back or stood still, or the gap is too long. */
const busyBetween = (from: Counted, to: Counted): Option<Busy> => {
  const [ms, total] = [to.at - from.at, to.total - from.total]
  if (ms <= 0 || ms > MOST_GAP_MS || total <= 0) return None()
  // The kernel lets the idle count go back a little, so the share is held to what is possible.
  const share = Math.min(1, Math.max(0, 1 - (to.idle - from.idle) / total))
  return Option({ percent: Math.round(share * 1000) / 10, at: to.at })
}

/**
 * How busy the processors are, from the counts that `count` gives. It remembers one count, so from the second time it is asked
 * on it can say. Until then it is null.
 */
export const busyMeter = (count: () => Either<Error, Ticks>): ((at: number) => Cpu["busy"]) => {
  const last = Ref<{ readonly from: Option<Counted>; readonly busy: Option<Busy> }>({ from: None(), busy: None() })
  const busy = (at: number): Either<Error, Option<Busy>> => {
    const { from, busy: before } = last.get()
    // Two pages can ask at almost the same time. The second gets what the first did, with the time it was measured.
    if (from.exists((f) => at >= f.at && at - f.at < LEAST_GAP_MS)) return Right(before)
    return count().map((ticks) => {
      const to = { ...ticks, at }
      const now = from.flatMap((f) => busyBetween(f, to))
      last.set({ from: Option(to), busy: now })
      return now
    })
  }
  return (at) => tried(() => busy(at).map((b) => b.orNull()))
}

/**
 * A reader that remembers one count of processor time, so from its second reading on it can say how busy that is. `diskPath` is a
 * full path on the filesystem to measure. It is asked about anew each time, so one that is mounted late is found.
 */
export const hardwareReader = (source: HardwareSource = REAL, diskPath = ROOT): ((at: number) => Hardware) => {
  const busy = busyMeter(() => ticksIn(source.text("/proc/stat")))
  return (at) => {
    const guest = tried<boolean>(() =>
      source.platform === "linux"
        ? Right(isGuest(source.text))
        : Left(new Error(`hardware is read on Linux only, and this is ${source.platform}`)),
    )
    const read = <T>(use: () => Either<Error, T>): Got<T> => ("why" in guest ? guest : tried(use))
    return {
      ...{ at, host: source.host(), guest },
      cpu: read(() =>
        chipIn(source.text("/proc/cpuinfo"), source.text).map((chip): Cpu => ({
          ...chip,
          busy: busy(at),
        })),
      ),
      ram: read(() => ramIn(source.text("/proc/meminfo"))),
      disk: read(() => diskAt(diskPath, source.root)),
    }
  }
}
/** One reading, with nothing before it. */
export const readHardware = (at: number, source: HardwareSource = REAL): Hardware => hardwareReader(source)(at)
