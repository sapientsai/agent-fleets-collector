#!/usr/bin/env node
import { homedir, hostname } from "node:os"
import { basename, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import { type Either, Left, Option, Right, Try } from "functype"

import { collect, COLLECT_EVERY_MS, hostFor, nameHint, readerFor } from "./collect"
import { readReadingFile, unreadable } from "./host-file"
import { type HostReading, hostReadingIn } from "./host-reading"
import { log } from "./log"
import { unitHints, unitText } from "./units"

const USAGE = `fleet-collect collect [--once | --watch] [--out <file>] [--host <name>] [--disk-path <path>] [--dry-run]
fleet-collect validate <file>
fleet-collect units --launchd | --systemd [--host <name>] [--out <file>] [--disk-path <path>]

collect writes this machine's hardware to a file. It opens no port and sends nothing.
  --once         write one reading and stop. This is what it does when nothing is said
  --watch        write one every ${COLLECT_EVERY_MS / 1000} seconds, until stopped
  --out <file>   where to write. Left out, it is ~/.local/state/fleet/hosts/<host>.json
  --host <name>  the machine's name in the file. Left out, it is the machine's own
  --disk-path <path>
                 measure the filesystem that holds this full path. Left out, it is the one that holds /
  --dry-run      print the reading, and write nothing

validate says whether a file is a good reading. A file is named <host>.json.

units prints a file that keeps "collect --watch" running, and says on stderr where to save it. It installs and starts nothing.
  --launchd      for macOS
  --systemd      for Linux
  --host, --out, --disk-path
                 as for collect

Exit code: 0 when it went well, 1 for a file that is refused, 2 when something is wrong with the command.`

const refuse = (why: string): Either<Error, never> => Left(new Error(why))

const MOST_PATH_BYTES = 4096
/** Checked before anything is read or written. It is not repeated, since it could move a terminal's cursor. */
const diskPathIn = (given: Option<string>): Either<Error, Option<string>> =>
  given.fold<Either<Error, Option<string>>>(
    () => Right(given),
    (path) => {
      if (!isAbsolute(path)) return refuse("--disk-path must be a full path, such as /srv")
      if (/\p{Cc}/u.test(path)) return refuse("--disk-path has a control character in it")
      if (Buffer.byteLength(path) > MOST_PATH_BYTES) return refuse(`--disk-path is over ${MOST_PATH_BYTES} bytes`)
      return Right(Option(resolve(path)))
    },
  )

const runCollect = async (args: ReadonlyArray<string>): Promise<number> => {
  const { values: v } = parseArgs({
    args: [...args],
    options: {
      once: { type: "boolean", default: false },
      watch: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      out: { type: "string" },
      host: { type: "string" },
      "disk-path": { type: "string" },
    },
  })
  if (v.once && v.watch) return Promise.reject(new Error("--once and --watch don't go together"))
  if (v.watch && v["dry-run"]) return Promise.reject(new Error("--watch and --dry-run don't go together"))
  const diskPath = diskPathIn(Option(v["disk-path"])).orThrow((e) => e)
  const options = {
    ...{ host: Option(v.host), out: Option(v.out).map((path) => resolve(path)) },
    hostsDir: join(homedir(), ".local", "state", "fleet", "hosts"),
    ...{ watch: v.watch, dryRun: v["dry-run"], everyMs: COLLECT_EVERY_MS },
    allowed: (path: string) => Right<Error, string>(path),
  }
  await collect(options, process.platform, readerFor(process.platform, diskPath.orUndefined()))
  return 0
}

const check = (path: string, now: number): Either<Error, HostReading> => {
  const file = basename(path)
  if (!/^[^.].*\.json$/.test(file)) return refuse("its name must be <host>.json")
  return Try(() => readReadingFile(path, Option(process.getuid?.())))
    .toEither(unreadable)
    .flatMap((read) => read.mapLeft((e) => ("code" in e ? unreadable(e) : e)))
    .flatMap((v) => hostReadingIn(v, file.slice(0, -".json".length), now))
}
const runValidate = (args: ReadonlyArray<string>): Promise<number> => {
  const { positionals } = parseArgs({ args: [...args], allowPositionals: true, options: {} })
  if (positionals.length !== 1) return Promise.reject(new Error("validate takes one file"))
  const path = resolve(positionals[0]!)
  // A file's name can hold what would move a terminal's cursor.
  const file = basename(path).replace(/\p{Cc}/gu, "?")
  return Promise.resolve(
    check(path, Date.now()).fold(
      (e) => {
        console.log(`${file} was refused: ${e.message}`)
        return 1
      },
      () => {
        console.log(`${file} is good`)
        return 0
      },
    ),
  )
}

const runUnits = (args: ReadonlyArray<string>): Promise<number> => {
  const { values: v } = parseArgs({
    args: [...args],
    options: {
      launchd: { type: "boolean", default: false },
      systemd: { type: "boolean", default: false },
      out: { type: "string" },
      host: { type: "string" },
      "disk-path": { type: "string" },
    },
  })
  if (v.launchd === v.systemd) return Promise.reject(new Error("units takes one of --launchd and --systemd"))
  // An empty one would become the folder that this runs in.
  if (v.out === "") return Promise.reject(new Error("--out needs a file"))
  const kind = v.launchd ? "launchd" : "systemd"
  const [host, own, cli] = [Option(v.host), hostname().toLowerCase(), fileURLToPath(import.meta.url)]
  // What `collect` would refuse at its start, a service would try again without end.
  const text = hostFor(host, own)
    .flatMap(() => diskPathIn(Option(v["disk-path"])))
    .flatMap((diskPath) =>
      unitText(kind, {
        ...{ node: process.execPath, cli, home: homedir() },
        ...{ host, out: Option(v.out).map((path) => resolve(path)), diskPath },
      }),
    )
    .orThrow((e) => e)
  console.log(text)
  unitHints(kind, cli, process.platform).forEach((hint) => log.info(hint))
  nameHint(host, own).forEach((hint) => log.warn(hint))
  return Promise.resolve(0)
}

const main = async (argv: ReadonlyArray<string>): Promise<number> => {
  const verb = argv.at(0)
  const args = argv.slice(1)
  if (verb === undefined || argv.includes("--help")) {
    console.log(USAGE)
    return verb === undefined ? 2 : 0
  }
  if (verb === "collect") return runCollect(args)
  if (verb === "validate") return runValidate(args)
  if (verb === "units") return runUnits(args)
  return Promise.reject(new Error(`no such command: ${verb}`))
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    log.error(e instanceof Error ? e.message : String(e))
    process.exit(2)
  },
)
