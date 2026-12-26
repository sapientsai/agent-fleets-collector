/**
 * A reading, from samples written by hand in the format that a Mac is known to print. Every name and
 * size is made up.
 */
import { readdirSync } from "node:fs"
import { join } from "node:path"

import { Option, Right } from "functype"
import { describe, expect, it, vi } from "vitest"

import { collect, COLLECTOR, hostFor, nameHint, readerFor, take } from "../src/collect"
import { darwinReader, type DarwinSource, ticksOver } from "../src/collect-darwin"
import { gpuReader, type GpuSource } from "../src/gpu"
import { type Hardware, hardwareReader } from "../src/hardware"
import { hostReadingIn, readingFrom } from "../src/host-reading"
import { hardwareAt, temp } from "./fixture"

const AT = 1_798_000_000_000
const BY = { ...COLLECTOR, platform: "linux" }
const noProgram: GpuSource = {
  platform: "linux",
  canRun: () => false,
  run: () => ({ said: Promise.reject(new Error("not asked")), ended: Promise.resolve() }),
}
const noGpu = gpuReader(noProgram).next

describe("a hardware reading as a file", () => {
  it("is one that a board takes", () => {
    const r = readingFrom(hardwareAt(AT), "press-shop", BY)
    expect(hostReadingIn(JSON.parse(JSON.stringify(r)), "press-shop", AT).orThrow()).toEqual(r)
    expect(r.cpu).toMatchObject({ threads: 16, clockMhz: 4900, clockBasis: "max", busyPercent: 40, busyAt: AT })
    expect(r.missing).toEqual({ gpu: "nobody looked" })
  })
  it("keeps no path in a reason, and says why for what it can't hold", () => {
    const odd: Hardware = {
      ...hardwareAt(AT),
      cpu: {
        value: {
          ...{ threads: 2, cores: { why: "ENOENT: no such file, open '/proc/made/up'" }, model: { value: "a/b" } },
          ...{ clock: { why: "x".repeat(300) }, busy: { value: null } },
        },
      },
      disk: { why: "/ is on tmpfs, which is memory and not disk" },
    }
    const r = readingFrom(odd, "press-shop", BY)
    expect(hostReadingIn(r, "press-shop", AT).isRight()).toBe(true)
    expect(r.missing).toMatchObject({
      "cpu.cores": "ENOENT: no such file, open 'up'",
      "cpu.model": "its name can't be told in a reading",
      "cpu.clockMhz": "x".repeat(200),
      "cpu.busyPercent": "waiting for a second CPU reading",
      disk: "the root is on tmpfs, which is memory and not disk",
    })
  })
  it("holds each card, and says why for a name that it can't hold", () => {
    const card = { memoryTotalBytes: 8, memoryUsedBytes: 1, busyPercent: null, missing: { busyPercent: "not given" } }
    const cards = {
      value: [
        { ...card, name: "Acme Loom 70" },
        { ...card, name: "Acme Loom 6000/8000" },
      ],
    }
    const r = readingFrom({ ...hardwareAt(AT), gpu: { at: AT, cards } }, "press-shop", BY)
    expect(hostReadingIn(r, "press-shop", AT).isRight()).toBe(true)
    const { missing: _, ...plain } = card
    expect(r.gpu!.devices).toEqual([
      { ...plain, name: "Acme Loom 70" },
      { ...plain, name: null },
    ])
    expect(r.missing).toEqual({
      ...{ "gpu.0.busyPercent": "not given", "gpu.1.busyPercent": "not given" },
      "gpu.1.name": "its name can't be told in a reading",
    })
    const failed = readingFrom({ ...hardwareAt(AT), gpu: { at: AT, cards: { why: "no /usr/bin/x" } } }, "a", BY)
    expect([failed.gpu, failed.missing]).toEqual([null, { gpu: "no x" }])
  })
  it("is all nulls with reasons where nobody can read", async () => {
    const read = hardwareReader({
      platform: "plan9",
      host: () => "box-a",
      text: () => "",
      root: () => ({ blocks: 1, bfree: 1, bsize: 1, memory: null }),
    })
    const r = await take(read, noGpu, "box-a", "plan9")
    expect([r.guest, r.cpu, r.ram, r.disk, r.gpu]).toEqual([null, null, null, null, null])
    expect(Object.keys(r.missing).toSorted()).toEqual(["cpu", "disk", "gpu", "guest", "ram"])
  })
  it("takes the machine's own name, or the one given, and no odd one", () => {
    expect(hostFor(Option.none(), "press-shop").orThrow()).toBe("press-shop")
    expect(hostFor(Option("box-a"), "Odd Name").orThrow()).toBe("box-a")
    for (const bad of ["Box", "a/b", "../a", "", ".a", "x".repeat(64)])
      expect(hostFor(Option(bad), "a").isLeft()).toBe(true)
    expect(hostFor(Option.none(), "odd name").isLeft()).toBe(true)
  })
})

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               20000.
Pages active:                            300000.
Pages inactive:                          290000.
Pages speculative:                         4000.
Pages throttled:                              0.
Pages wired down:                        100000.
Pages purgeable:                          10000.
"Translation faults":                 900000000.
File-backed pages:                       200000.
Anonymous pages:                         394000.
Pages stored in compressor:              500000.
Pages occupied by compressor:            150000.
Swapins:                                      0.
`
const DF = `Filesystem     1024-blocks     Used Available Capacity  Mounted on
/dev/disk3s1s1   480000000 11000000 180000000     6%    /
`
const MAC: Readonly<Record<string, string>> = {
  "/usr/sbin/sysctl -n kern.hv_vmm_present": "0\n",
  "/usr/sbin/sysctl -n hw.logicalcpu": "10\n",
  "/usr/sbin/sysctl -n hw.physicalcpu": "10\n",
  "/usr/sbin/sysctl -n hw.memsize": "17179869184\n",
  "/usr/sbin/sysctl -n machdep.cpu.brand_string": "Acme Orchard 4\n",
  "/usr/bin/vm_stat ": VM_STAT,
  "/bin/df -k -P /": DF,
}
const mac = (more: Readonly<Record<string, string>> = {}): DarwinSource => ({
  host: () => "orchard",
  run: (program, args) => {
    const said = { ...MAC, ...more }[`${program} ${args.join(" ")}`]
    if (said === undefined) throw Object.assign(new Error("Command failed: /made/up"), { status: 1 })
    return said
  },
  ticks: () => ({ total: 1000, idle: 900 }),
})
/** One that gives each of these counts in turn, and then the last one again and again. */
const counting = (...counts: ReadonlyArray<readonly [total: number, idle: number]>): DarwinSource => {
  const left = [...counts]
  return {
    ...mac(),
    ticks: () => {
      const [total, idle] = left.length > 1 ? left.shift()! : left[0]!
      return { total, idle }
    },
  }
}
const busyOf = ({ cpu }: Hardware) => ("value" in cpu ? cpu.value.busy : cpu)
describe("a Mac, from samples written by hand", () => {
  it("reads its processor, memory and disk", async () => {
    const source = counting([1000, 900], [2000, 1650])
    const r = await take(
      darwinReader(source),
      gpuReader({ ...noProgram, platform: "darwin" }).next,
      "orchard",
      "darwin",
    )
    expect(r).toMatchObject({
      ...{ guest: false, collector: { platform: "darwin" } },
      cpu: { threads: 10, cores: 10, model: "Acme Orchard 4", clockMhz: null },
      // What programs made and can't be thrown away, what is wired, and what was squeezed.
      ram: { usedBytes: (394_000 - 10_000 + 100_000 + 150_000) * 16_384, totalBytes: 17_179_869_184 },
      // All that is not free, not only what this one volume holds.
      disk: { usedBytes: 300_000_000 * 1024, totalBytes: 480_000_000 * 1024 },
    })
    expect([r.gpu, r.missing.gpu]).toEqual([null, "a GPU is read on Linux only, and this is darwin"])
    // One reading that is asked for by itself waits for the second count, as on Linux.
    expect([r.cpu!.busyPercent, r.cpu!.busyAt]).toEqual([25, r.at])
    expect(r.missing).not.toHaveProperty("cpu.busyPercent")
  })
  it("says how busy it is from the second count on", () => {
    const read = darwinReader(counting([1000, 900], [2000, 1650], [3000, 1650]))
    expect(busyOf(read(AT))).toEqual({ value: null })
    expect(busyOf(read(AT + 1000))).toEqual({ value: { percent: 25, at: AT + 1000 } })
    // Too soon to count again, so it is what it was.
    expect(busyOf(read(AT + 1100))).toEqual({ value: { percent: 25, at: AT + 1000 } })
    expect(busyOf(read(AT + 2000))).toEqual({ value: { percent: 100, at: AT + 2000 } })
    expect(busyOf(read(AT + 63_000))).toEqual({ value: null })
  })
  it("begins again when the counters went back", () => {
    const read = darwinReader(counting([5000, 4000], [100, 90], [200, 140]))
    expect([0, 1000].map((ms) => busyOf(read(AT + ms)))).toEqual([{ value: null }, { value: null }])
    expect(busyOf(read(AT + 2000))).toEqual({ value: { percent: 50, at: AT + 2000 } })
  })
  it("still tells the rest when nobody counts its processor time", () => {
    const none = ticksOver([])
    expect(none).toEqual({ total: 0, idle: 0 })
    for (const ticks of [none, { total: Number.NaN, idle: 1 }, { total: 1.5, idle: 1 }, { total: 2 ** 60, idle: 1 }]) {
      const h = darwinReader({ ...mac(), ticks: () => ticks })(AT)
      expect(busyOf(h)).toEqual({ why: "the system gives no count of processor time" })
      expect([h.cpu, h.ram, h.disk].every((got) => "value" in got)).toBe(true)
      const r = readingFrom(h, "orchard", BY)
      expect(hostReadingIn(r, "orchard", AT).isRight()).toBe(true)
    }
  })
  it("adds up the time of every processor, and all kinds of it", () => {
    const times = { user: 1, nice: 20, sys: 300, idle: 4000, irq: 50_000 }
    expect(ticksOver([{ times }, { times }])).toEqual({ total: 108_642, idle: 8000 })
  })
  it("knows a guest, and an older one's speed", () => {
    const more = {
      "/usr/sbin/sysctl -n kern.hv_vmm_present": "1\n",
      "/usr/sbin/sysctl -n hw.cpufrequency_max": "2600000000\n",
    }
    const h = darwinReader(mac(more))(AT)
    expect(h.guest).toEqual({ value: true })
    expect(h.cpu).toMatchObject({ value: { clock: { value: { mhz: 2600, basis: "max" } } } })
  })
  it("says why for each part that it can't read, with no path", () => {
    const h = darwinReader(mac({ "/usr/bin/vm_stat ": "nothing", "/bin/df -k -P /": "nothing" }))(AT)
    expect([h.ram, h.disk]).toEqual([{ why: "vm_stat has no page size" }, { why: "df has no line for the root" }])
    const none = darwinReader({
      ...mac(),
      run: () => {
        throw Object.assign(new Error("spawn /made/up ENOENT"), { code: "ENOENT" })
      },
    })(AT)
    const why = { why: "sysctl could not be asked (ENOENT)" }
    expect([none.guest, none.cpu, none.ram, none.disk]).toEqual([why, why, why, why])
  })
})

describe("the disk of another path on a Mac", () => {
  const POOL = "/Volumes/Big Pool"
  const BIG = `Filesystem     1024-blocks      Used Available Capacity  Mounted on
/dev/disk9s2    8000000000 100000000 6000000000     2%    /Volumes/Big Pool
`
  const big = { [`/bin/df -k -P ${POOL}`]: BIG }
  const ownDisk = "the path given for the disk is on the system's own disk, so what belongs there may not be mounted"
  it("is asked for by that path, whose name can hold spaces", () => {
    const asked: string[] = []
    const isOnRoot = (path: string) => (asked.push(path), false)
    const h = darwinReader({ ...mac(big), isOnRoot }, POOL)(AT)
    expect(h.disk).toEqual({ value: { usedBytes: 2_000_000_000 * 1024, totalBytes: 8_000_000_000 * 1024 } })
    expect(asked).toEqual([POOL])
    expect(darwinReader({ ...mac(big), isOnRoot })(AT).disk).toEqual(darwinReader(mac())(AT).disk)
    expect(asked).toEqual([POOL])
  })
  it("is null with its reason when the path is absent, or not mounted, or nobody can say", () => {
    const gone = (path: string): never => {
      throw Object.assign(new Error(`ENOENT: made up, stat '${path}'`), { code: "ENOENT" })
    }
    for (const [more, why] of [
      [{ isOnRoot: gone }, "the path given for the disk is not there"],
      [{ isOnRoot: () => true }, ownDisk],
      [{}, ownDisk],
    ] as const) {
      const h = darwinReader({ ...mac(big), ...more }, POOL)(AT)
      expect(h.disk).toEqual({ why })
      expect(h.ram).toHaveProperty("value")
      const r = readingFrom(h, "orchard", BY)
      expect(hostReadingIn(r, "orchard", AT).orThrow().missing.disk).toBe(why)
    }
  })
})

describe("the disk of another path on this machine", () => {
  const isRead = process.platform === "linux" || process.platform === "darwin"
  const diskOf = (path?: string) => readerFor(process.platform, path)(Date.now()).disk
  // On a Mac this folder is on the second of the system's two volumes, and so on another device than `/`.
  it.runIf(isRead)("is null for a folder on the system's own disk", () => {
    expect(diskOf()).toHaveProperty("value")
    expect(diskOf("/etc")).toEqual({
      why: "the path given for the disk is on the system's own disk, so what belongs there may not be mounted",
    })
  })
  it.runIf(isRead)("is null for a path that is not there, though a folder above it is", () => {
    expect(diskOf(join(temp(), "pool"))).toEqual({ why: "the path given for the disk is not there" })
  })
})

describe("a name that a board is not likely to know", () => {
  const LOCAL = [
    ["localhost", "is localhost"],
    ["orchard.local", "ends in .local"],
    ["orchard.localdomain", "ends in .localdomain"],
  ] as const
  it("is told, without the name itself, when nobody gave another", () => {
    for (const [own, how] of LOCAL) {
      expect(nameHint(Option.none(), own).orThrow()).toBe(
        `this machine's name ${how}; a board matches the file's name to a machine's id, so give --host <id>`,
      )
      expect(nameHint(Option("box-a"), own).isNone()).toBe(true)
    }
    for (const own of ["press-shop", "local", "localhost-2", "orchard.lan", "mylocal", "orchard.local.lan"])
      expect(nameHint(Option.none(), own).isNone()).toBe(true)
  })
  it("is told once on stderr, before anything is written, and stdout and the file stay as they were", async () => {
    const said: string[] = []
    const hear = (from: string) => (chunk: unknown) => {
      said.push(`${from} ${String(chunk)}`)
    }
    const spies = [
      vi.spyOn(console, "log").mockImplementation(hear("out")),
      ...(["error", "warn"] as const).map((m) => vi.spyOn(console, m).mockImplementation(hear("err"))),
      vi.spyOn(process.stderr, "write").mockImplementation((chunk) => (hear("err")(chunk), true)),
    ]
    const dir = temp()
    const run = async (host: Option<string>, dryRun: boolean): Promise<ReadonlyArray<string>> => {
      said.length = 0
      const options = {
        host,
        out: Option.none<string>(),
        hostsDir: dir,
        watch: false,
        dryRun,
        everyMs: 1000,
        allowed: (path: string) => Right(path),
      }
      await collect(options, "darwin", darwinReader({ ...mac(), host: () => "orchard.local" }))
      return [...said]
    }
    try {
      const dry = await run(Option.none(), true)
      expect(dry).toHaveLength(2)
      expect(dry[0]).toMatch(/^err fleet-collect: this machine's name ends in \.local; /)
      expect(hostReadingIn(JSON.parse(dry[1]!.slice(4)), "orchard.local", Date.now()).isRight()).toBe(true)
      expect(readdirSync(dir)).toEqual([])
      const wrote = await run(Option.none(), false)
      expect(wrote.map((s) => s.slice(0, 3))).toEqual(["err", "out"])
      expect(readdirSync(dir)).toEqual(["orchard.local.json"])
      expect((await run(Option("box-a"), true)).map((s) => s.slice(0, 3))).toEqual(["out"])
    } finally {
      spies.forEach((s) => s.mockRestore())
    }
  })
})
