/**
 * What macOS says of its processor, memory and disk, in the same words as `hardware.ts`. It runs three programs of the system by
 * their full paths, with no shell. How busy the processor is comes from Node itself.
 *
 * A Mac with an Apple processor has run it, and what those programs printed there was read right. The samples in the tests are
 * still written by hand, all of them. No Mac with an Intel processor and no Mac in a virtual machine has run it.
 */
import { execFileSync } from "node:child_process"
import { statSync } from "node:fs"
import { cpus, hostname } from "node:os"

import { type Either, Left, Option, Right, Try } from "functype"

import { tried } from "./got"
import { askedOf, busyMeter, type Clock, type Cpu, type Hardware, ROOT, type Ticks, type Use, useOf } from "./hardware"

export type DarwinSource = {
  readonly host: () => string
  /** What a program printed. Throws when it could not be run, or gave an error. */
  readonly run: (program: string, args: ReadonlyArray<string>) => string
  /** The time that all processors together have counted. */
  readonly ticks: () => Ticks
  /** Whether a path is on the system's own disk. Throws when it is not there. Left out, every path counts as so. */
  readonly isOnRoot?: (path: string) => boolean
}
/** Node gives a list with nothing in it when it can't tell, and then both are 0. */
export const ticksOver = (all: ReadonlyArray<Pick<ReturnType<typeof cpus>[number], "times">>): Ticks => ({
  total: all.reduce((sum, { times: t }) => sum + t.user + t.nice + t.sys + t.idle + t.irq, 0),
  idle: all.reduce((sum, { times }) => sum + times.idle, 0),
})
const LIMIT_MS = 2000
/**
 * The system is on two volumes: `/`, which is sealed, and this one, which holds all that can be written. A folder that somebody
 * made to mount a pool on is on the second. So it is on another device than `/`, and yet on the system's own disk.
 */
const SYSTEM_VOLUMES = [ROOT, "/System/Volumes/Data"]
const REAL: DarwinSource = {
  host: () => hostname().toLowerCase(),
  run: (program, args) =>
    execFileSync(program, args, {
      ...{ encoding: "utf8", timeout: LIMIT_MS, killSignal: "SIGKILL", maxBuffer: 64 * 1024 },
      // Numbers and names are then the same in every language.
      ...{ stdio: ["ignore", "pipe", "ignore"], env: { LC_ALL: "C" } },
    }),
  ticks: () => ticksOver(cpus()),
  isOnRoot: (path) => {
    const { dev } = statSync(path)
    return SYSTEM_VOLUMES.some((own) => statSync(own, { throwIfNoEntry: false })?.dev === dev)
  },
}
/** The system's own message can hold a path, so only its code is told. */
const whyFailed = (name: string, e: Error): Error => {
  const { code, status } = e as { readonly code?: unknown; readonly status?: unknown }
  const said = Option(code).orElse(() => Option(status).map((n) => `exit ${String(n)}`))
  return new Error(`${name} could not be asked (${said.map(String).getOrElse(() => e.name)})`)
}

/** The memory that programs hold and could not give back: what they made, what is wired, and what was squeezed. */
export const ramInVmStat = (text: string, totalBytes: number): Either<Error, Use> => {
  const number = (pattern: RegExp, what: string): Either<Error, number> =>
    Option(pattern.exec(text)?.[1])
      .map(Number)
      .toEither(() => new Error(`vm_stat has no ${what}`))
  const pages = (name: string) => number(new RegExp(`^"?${name}"?:\\s+(\\d+)\\.$`, "m"), name)
  return number(/page size of (\d+) bytes/, "page size").flatMap((size) =>
    pages("Anonymous pages").flatMap((made) =>
      pages("Pages purgeable").flatMap((purgeable) =>
        pages("Pages wired down").flatMap((wired) =>
          pages("Pages occupied by compressor").flatMap((squeezed) =>
            useOf((Math.max(0, made - purgeable) + wired + squeezed) * size, totalBytes),
          ),
        ),
      ),
    ),
  )
}
/** Volumes share one disk there, and "Used" is of one volume only. So what is not free counts as used. A name can hold spaces. */
export const diskInDf = (text: string): Either<Error, Use> =>
  Option(/^\S.*?\s(\d+)\s+(\d+)\s+(\d+)\s+\d+%\s+\/.*$/m.exec(text))
    .toEither(() => new Error("df has no line for the root"))
    .flatMap(([, total, , free]) => useOf((Number(total) - Number(free)) * 1024, Number(total) * 1024))

/** A reader that remembers one count of processor time, and takes a `diskPath`, as the Linux one does. */
export const darwinReader = (source: DarwinSource = REAL, diskPath = ROOT): ((at: number) => Hardware) => {
  const busy = busyMeter(() => {
    const { total, idle } = source.ticks()
    return [total, idle].every(Number.isSafeInteger) && total > 0
      ? Right({ total, idle })
      : Left(new Error("the system gives no count of processor time"))
  })
  return (at) => {
    const run = (program: string, args: ReadonlyArray<string>): Either<Error, string> =>
      Try(() => source.run(program, args)).toEither((e) => whyFailed(program.slice(program.lastIndexOf("/") + 1), e))
    const sysctl = (key: string): Either<Error, string> =>
      run("/usr/sbin/sysctl", ["-n", key])
        .map((said) => said.trim())
        .flatMap((said) => (said === "" ? Left(new Error(`sysctl gives no ${key}`)) : Right(said)))
    const count = (key: string): Either<Error, number> =>
      sysctl(key).flatMap((said) =>
        /^\d+$/.test(said) && Number.isSafeInteger(Number(said)) && Number(said) > 0
          ? Right(Number(said))
          : Left(new Error(`sysctl gives no number for ${key}`)),
      )
    const guest = tried<boolean>(() =>
      sysctl("kern.hv_vmm_present").flatMap((said) =>
        said === "0" || said === "1"
          ? Right(said === "1")
          : Left(new Error("sysctl doesn't say whether it is a guest")),
      ),
    )
    // Apple's own processors don't give a speed.
    const clock = (): Either<Error, Clock> =>
      count("hw.cpufrequency_max")
        .map((hz): Clock => ({ mhz: Math.round(hz / 1e6), basis: "max" }))
        .mapLeft(() => new Error("the system gives no speed for it"))
    const chip = (): Either<Error, Cpu> =>
      count("hw.logicalcpu").map((threads) => ({
        threads,
        cores: tried(() => count("hw.physicalcpu")),
        model: tried(() => sysctl("machdep.cpu.brand_string")),
        clock: tried(clock),
        busy: busy(at),
      }))
    const df = (path: string): Either<Error, Use> => run("/bin/df", ["-k", "-P", path]).flatMap(diskInDf)
    const disk = (): Either<Error, Use> =>
      diskPath === ROOT
        ? df(ROOT)
        : askedOf(
            () => source.isOnRoot?.(diskPath) ?? true,
            (isOnRoot) => isOnRoot,
          ).flatMap(() => df(diskPath))
    const isKnown = "value" in guest
    return {
      ...{ at, host: source.host(), guest },
      cpu: isKnown ? tried(chip) : guest,
      ram: isKnown
        ? tried(() =>
            count("hw.memsize").flatMap((total) => run("/usr/bin/vm_stat", []).flatMap((t) => ramInVmStat(t, total))),
          )
        : guest,
      disk: isKnown ? tried(disk) : guest,
    }
  }
}
