/**
 * `fleet-collect collect`: this machine's own hardware, written to `hosts/<host>.json` for a board to read. It opens no port and sends
 * nothing. Bringing the file to another machine is its owner's own step.
 */
import { renameSync, rmSync, writeFileSync } from "node:fs"
import { basename, dirname, join } from "node:path"
import { setTimeout as wait } from "node:timers/promises"

import { type Either, Left, Option, Right } from "functype"

import { version } from "../package.json" with { type: "json" }
import { darwinReader } from "./collect-darwin"
import { valueIn } from "./got"
import { gpuReader, type GpuReading } from "./gpu"
import { type Hardware, hardwareReader, ROOT } from "./hardware"
import { HOST, type HostReading, hostReadingIn, readingFrom } from "./host-reading"
import { log } from "./log"
import { makePrivateDir } from "./private-dir"

export const COLLECT_EVERY_MS = 10_000
/**
 * This package. The build puts the version in, so what is built reads no file for it and can go into another program. A reading
 * holds no slash, so a name with a scope in front would not do.
 */
export const COLLECTOR = { name: "agent-fleets-collector", version } as const
/** How far apart the two readings are that say how busy the processor is. */
const APART_MS = 500

export type Reader = (at: number) => Hardware
/**
 * Anything but Linux and macOS gets the Linux reader, which reads nothing there and says so. `diskPath` is a full path on the
 * filesystem that is told as the disk.
 */
export const readerFor = (platform: string, diskPath = ROOT): Reader =>
  platform === "darwin" ? darwinReader(undefined, diskPath) : hardwareReader(undefined, diskPath)

/** The name to write under: the one that was given, or else the machine's own. */
export const hostFor = (given: Option<string>, own: string): Either<Error, string> =>
  given.fold<Either<Error, string>>(
    () =>
      HOST.test(own) ? Right(own) : Left(new Error("this machine's name can't be a host's name; give one with --host")),
    (host) =>
      HOST.test(host)
        ? Right(host)
        : Left(new Error("--host must be small letters, digits, dots, dashes and underscores, and at most 63 of them")),
  )

const LOCAL_NAME = /^localhost$|\.(?:local|localdomain)$/
/** What to say when nobody gave a name, and the machine's own is one that a list is not likely to have. It never repeats it. */
export const nameHint = (given: Option<string>, own: string): Option<string> =>
  Option(LOCAL_NAME.exec(own)?.[0])
    .filter(() => given.isNone())
    .map(
      (end) =>
        `this machine's name ${end === own ? "is" : "ends in"} ${end}; a board matches the file's name to a machine's id, so give --host <id>`,
    )

/** One reading, checked just as a board will. It waits for the graphics card first, which has 2 seconds. It asks again when only a second one can say how busy the processor is. */
export const take = async (
  read: Reader,
  askGpu: (now: number) => Promise<GpuReading>,
  host: string,
  platform: string,
): Promise<HostReading> => {
  const gpu = await askGpu(Date.now())
  const first = read(Date.now())
  const isWaiting = valueIn(first.cpu).exists(({ busy }) => "value" in busy && busy.value === null)
  if (isWaiting) await wait(APART_MS)
  const hardware = isWaiting ? read(Date.now()) : first
  return hostReadingIn(readingFrom({ ...hardware, gpu }, host, { ...COLLECTOR, platform }), host, hardware.at).orThrow(
    (e) => e,
  )
}

/** Swapped in whole. The draft has this process in its name, so two that write the same file never share one. */
const put = (path: string, reading: HostReading): void => {
  makePrivateDir(dirname(path))
  const draft = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`)
  // One left by a crash could have other permissions, and writing over it would keep them.
  rmSync(draft, { force: true })
  try {
    writeFileSync(draft, `${JSON.stringify(reading)}\n`, { mode: 0o600, flag: "wx" })
    renameSync(draft, path)
  } catch (e) {
    rmSync(draft, { force: true })
    throw e
  }
}

export type CollectOptions = {
  readonly host: Option<string>
  /** Left out, it is `<host>.json` in `hostsDir`. */
  readonly out: Option<string>
  readonly hostsDir: string
  readonly watch: boolean
  readonly dryRun: boolean
  readonly everyMs: number
  /** Whether this path may be written, asked before anything is. Left with the reason when it may not. */
  readonly allowed: (path: string) => Either<Error, string>
}
/** When each reading is due, `everyMs` apart, until the stop. */
async function* ticks(everyMs: number, stop: AbortSignal): AsyncGenerator<void, void, void> {
  while (!stop.aborted) {
    const began = Date.now()
    yield
    await wait(Math.max(0, began + everyMs - Date.now()), undefined, { signal: stop }).catch(() => undefined)
  }
}
/** Writes one reading, or one each `everyMs` until a stop signal. */
export const collect = async (
  o: CollectOptions,
  platform: string = process.platform,
  read: Reader = readerFor(platform),
): Promise<void> => {
  const gpu = gpuReader()
  const own = read(Date.now()).host
  const host = hostFor(o.host, own).orThrow((e) => e)
  const out = o.allowed(o.out.getOrElse(() => join(o.hostsDir, `${host}.json`))).orThrow((e) => e)
  nameHint(o.host, own).forEach((hint) => log.warn(hint))
  if (o.dryRun) {
    console.log(JSON.stringify(await take(read, gpu.next, host, platform), null, 2))
    return
  }
  if (basename(out) !== `${host}.json`) log.warn(`a board takes this file only when it is named ${host}.json`)
  if (!o.watch) {
    put(out, await take(read, gpu.next, host, platform))
    console.log(out)
    return
  }
  const stop = new AbortController()
  ;(["SIGINT", "SIGTERM", "SIGHUP"] as const).forEach((s) => process.once(s, () => stop.abort()))
  for await (const _ of ticks(o.everyMs, stop.signal)) put(out, await take(read, gpu.next, host, platform))
}
