/** The two commands, run as a person would. */
import { type ChildProcess, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { COLLECTOR } from "../src/collect"
import { type HostReading, hostReadingIn } from "../src/host-reading"
import { temp } from "./fixture"

// Each run starts Node, which a busy machine can take seconds for.
vi.setConfig({ testTimeout: 60_000 })

const TSX = ["--import", "tsx"]
const run = (args: ReadonlyArray<string>, home = temp()) => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [...TSX, "src/cli.ts", ...args], {
    ...{ encoding: "utf8", env: { ...process.env, HOME: home } },
    // One that never ends has to fail, and not to hold everything up.
    ...{ timeout: 15_000, killSignal: "SIGKILL" },
  })
  return { status, stdout, stderr }
}
const read = (path: string): HostReading =>
  hostReadingIn(JSON.parse(readFileSync(path, "utf8")), "box-a", Date.now()).orThrow()
const isRead = process.platform === "linux" || process.platform === "darwin"

describe("fleet-collect collect", () => {
  const started = new Set<ChildProcess>()
  afterEach(async () => {
    await Promise.all(
      [...started].map(async (p) => {
        if (p.exitCode === null && p.signalCode === null) {
          const closed = once(p, "close")
          p.kill("SIGKILL")
          await closed
        }
      }),
    )
    started.clear()
  })

  it.runIf(isRead)("prints a real reading of this machine with --dry-run, and writes nothing", () => {
    const home = temp()
    const got = run(["collect", "--once", "--dry-run", "--host", "box-a"], home)
    expect([got.status, got.stderr]).toEqual([0, ""])
    const r = hostReadingIn(JSON.parse(got.stdout), "box-a", Date.now()).orThrow()
    expect(r.collector).toEqual({ ...COLLECTOR, platform: process.platform })
    expect(r.cpu!.threads).toBeGreaterThan(0)
    expect(r.cpu!.busyPercent).not.toBeNull()
    expect(r.ram!.totalBytes).toBeGreaterThan(0)
    expect(readdirSync(home)).toEqual([])
  })
  it("writes in the home folder, for its owner alone, with no draft left", () => {
    const home = temp()
    const got = run(["collect", "--host", "box-a"], home)
    const hosts = join(home, ".local", "state", "fleet", "hosts")
    const path = join(hosts, "box-a.json")
    expect([got.status, got.stdout, got.stderr]).toEqual([0, `${path}\n`, ""])
    expect([statSync(path).mode & 0o777, statSync(hosts).mode & 0o777]).toEqual([0o600, 0o700])
    expect(readdirSync(hosts)).toEqual(["box-a.json"])
    expect(read(path).host).toBe("box-a")
  })
  it("warns when a board would not take the name", () => {
    const out = join(temp(), "other.json")
    const got = run(["collect", "--host", "box-a", "--out", out])
    const why = "fleet-collect: a board takes this file only when it is named box-a.json\n"
    expect([got.status, got.stderr]).toEqual([0, why])
    expect(existsSync(out)).toBe(true)
  })
  it("refuses what doesn't go together, and writes nothing", () => {
    const home = temp()
    for (const [args, why] of [
      [["--once", "--watch"], "--once and --watch don't go together"],
      [["--watch", "--dry-run"], "--watch and --dry-run don't go together"],
      [["--host", "Box A"], "--host must be small letters"],
      [["--port", "80"], "Unknown option '--port'"],
      [["--disk-path", "pool"], "--disk-path must be a full path"],
      [["--disk-path", ""], "--disk-path must be a full path"],
      [["--disk-path", "/a\u001b[2Jb"], "--disk-path has a control character in it"],
      [["--disk-path", `/${"x".repeat(4096)}`], "--disk-path is over 4096 bytes"],
    ] as const) {
      const got = run(["collect", ...args], home)
      expect([got.status, got.stdout]).toEqual([2, ""])
      expect(got.stderr).toContain(why)
    }
    expect(readdirSync(home)).toEqual([])
  })
  it.runIf(isRead)("measures the disk of --disk-path, and says why when it can't", () => {
    const reading = (...args: ReadonlyArray<string>): HostReading => {
      const got = run(["collect", "--dry-run", "--host", "box-a", ...args])
      expect([got.status, got.stderr]).toEqual([0, ""])
      return hostReadingIn(JSON.parse(got.stdout), "box-a", Date.now()).orThrow()
    }
    const path = join(temp(), "x".repeat(200), "pool")
    const { disk, missing } = reading("--disk-path", path)
    expect([disk, missing.disk]).toEqual([null, "the path given for the disk is not there"])
    // Made plain first, so this is `/` itself.
    expect(reading("--disk-path", "/etc/..").disk!.totalBytes).toBe(reading().disk!.totalBytes)
  })
  it("goes on with --watch while a disk is absent, and has it once it is there", async () => {
    const dir = temp()
    const [path, pool] = [join(dir, "box-a.json"), join(dir, "pool")]
    const program = `
      import { statSync } from "node:fs"
      import { Option, Right } from "functype"
      import { collect, hardwareReader } from "./src/index.ts"
      const root = (path) => (statSync(path), { blocks: 9, bfree: 1, bsize: 4096, memory: null, isOnRoot: false })
      const source = { platform: "linux", host: () => "box-a", text: () => "", root }
      const options = { host: Option("box-a"), out: Option.none(), hostsDir: ${JSON.stringify(dir)} }
      const more = { watch: true, dryRun: false, everyMs: 100, allowed: (p) => Right(p) }
      await collect({ ...options, ...more }, "linux", hardwareReader(source, ${JSON.stringify(pool)}))`
    const p = spawn(process.execPath, [...TSX, "--input-type=module", "-e", program])
    started.add(p)
    await vi.waitUntil(() => existsSync(path), { timeout: 15_000, interval: 50 })
    const first = read(path)
    expect([first.disk, first.missing.disk]).toEqual([null, "the path given for the disk is not there"])
    await vi.waitUntil(() => read(path).at > first.at, { timeout: 15_000, interval: 50 })
    mkdirSync(pool)
    await vi.waitUntil(() => read(path).disk !== null, { timeout: 15_000, interval: 50 })
    expect(read(path).disk).toEqual({ usedBytes: 8 * 4096, totalBytes: 9 * 4096 })
    expect(p.exitCode).toBeNull()
  })
  it("goes on with --watch until it is told to stop", async () => {
    const path = join(temp(), "box-a.json")
    const p = spawn(process.execPath, [...TSX, "src/cli.ts", "collect", "--watch", "--host", "box-a", "--out", path])
    started.add(p)
    await vi.waitUntil(() => existsSync(path), { timeout: 15_000, interval: 50 })
    expect([p.exitCode, read(path).host]).toEqual([null, "box-a"])
    const closed = once(p, "close")
    p.kill("SIGTERM")
    expect((await closed)[0]).toBe(0)
    expect(readdirSync(join(path, ".."))).toEqual(["box-a.json"])
  })
  it("writes again and again, each time it is due", async () => {
    const dir = temp()
    const path = join(dir, "box-a.json")
    const program = `
      import { Option, Right } from "functype"
      import { collect } from "./src/index.ts"
      const [host, out] = [Option("box-a"), Option.none()]
      const hostsDir = ${JSON.stringify(dir)}
      await collect({ host, out, hostsDir, watch: true, dryRun: false, everyMs: 300, allowed: (p) => Right(p) })`
    const p = spawn(process.execPath, [...TSX, "--input-type=module", "-e", program])
    started.add(p)
    await vi.waitUntil(() => existsSync(path), { timeout: 15_000, interval: 50 })
    const first = read(path).at
    await vi.waitUntil(() => read(path).at > first, { timeout: 15_000, interval: 50 })
    const closed = once(p, "close")
    p.kill("SIGTERM")
    expect((await closed)[0]).toBe(0)
  })
})

describe("fleet-collect validate", () => {
  const fresh = (name: string, more: object = {}): string => {
    const good = JSON.parse(readFileSync("test/fixtures/host-reading/good/box-a.json", "utf8")) as HostReading
    const path = join(temp(), name)
    writeFileSync(path, JSON.stringify({ ...good, ...more }), { mode: 0o600 })
    return path
  }
  it("says that a good file is good", () => {
    expect(run(["validate", fresh("box-a.json")])).toEqual({ status: 0, stdout: "box-a.json is good\n", stderr: "" })
  })
  it("says why one is refused, and never what is in it", () => {
    const got = run(["validate", fresh("box-a.json", { hunter: 1 })])
    const why = "box-a.json was refused: the file has a key that version 1 doesn't know\n"
    expect(got).toEqual({ status: 1, stdout: why, stderr: "" })
  })
  it("refuses a file by its rights, its name, or because it can't be read", () => {
    const open = fresh("box-a.json")
    chmodSync(open, 0o644)
    const folder = join(temp(), "box-a.json")
    mkdirSync(folder)
    for (const [path, why] of [
      [fresh("box-b.json"), "box-b.json was refused: the host in it is not the one that it is named after"],
      [fresh("box-a.txt"), "box-a.txt was refused: its name must be <host>.json"],
      [fresh("box\u001b[2J.json"), "box?[2J.json was refused: the host in it is not the one that it is named after"],
      [open, "box-a.json was refused: other users have rights to it; run chmod 600 on it"],
      [folder, "box-a.json was refused: it is not a regular file"],
      [join(temp(), "box-a.json"), "box-a.json was refused: it can't be read (ENOENT)"],
    ] as const)
      expect(run(["validate", path])).toEqual({ status: 1, stdout: `${why}\n`, stderr: "" })
  })
  it("takes one file", () => {
    for (const args of [[], ["a.json", "b.json"]])
      expect(run(["validate", ...args])).toEqual({
        ...{ status: 2, stdout: "", stderr: "fleet-collect: validate takes one file\n" },
      })
  })
})

describe("the command", () => {
  it("shows its help, and gives 2 when nothing or something else was asked", () => {
    const help = run(["--help"])
    expect([help.status, help.stderr]).toEqual([0, ""])
    expect(help.stdout).toContain("fleet-collect validate <file>")
    expect(run([]).status).toBe(2)
    expect(run(["sync"])).toEqual({ status: 2, stdout: "", stderr: "fleet-collect: no such command: sync\n" })
  })
})
