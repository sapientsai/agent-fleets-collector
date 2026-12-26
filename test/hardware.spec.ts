import { readFileSync } from "node:fs"
import { hostname } from "node:os"

import { describe, expect, it } from "vitest"

import { type Hardware, hardwareReader, type HardwareSource, readHardware } from "../src/hardware"
import { hostReadingIn, readingFrom } from "../src/host-reading"

const AT = 1_770_000_000_000
const MEMINFO = `MemTotal:       16000000 kB
MemFree:         1000000 kB
MemAvailable:   12000000 kB
SwapTotal:       4000000 kB
`
const FILES: Readonly<Record<string, string>> = {
  "/proc/meminfo": MEMINFO,
  "/proc/sys/kernel/osrelease": "6.8.0-45-generic\n",
  "/proc/cpuinfo": "processor\t: 0\nflags\t\t: fpu vme sse2\n",
  "/proc/stat": "cpu  100 0 100 800 0 0 0 0 0 0\n",
}
const from = (files: Readonly<Record<string, string>> = {}, more: Partial<HardwareSource> = {}): HardwareSource => ({
  platform: "linux",
  host: () => "press-shop",
  text: (path) => {
    const text = { ...FILES, ...files }[path]
    if (text === undefined) throw new Error(`there is no ${path}`)
    return text
  },
  root: () => ({ blocks: 1000, bfree: 400, bsize: 4096, memory: null }),
  ...more,
})
const root = (more: Partial<ReturnType<HardwareSource["root"]>>): Partial<HardwareSource> => ({
  root: () => ({ blocks: 1000, bfree: 400, bsize: 4096, memory: null, ...more }),
})

describe("what the memory and disk hold", () => {
  it("counts memory that is not available, and disk that is not free", () => {
    expect(readHardware(AT, from())).toMatchObject({
      ...{ at: AT, host: "press-shop", guest: { value: false } },
      ram: { value: { usedBytes: 4_000_000 * 1024, totalBytes: 16_000_000 * 1024 } },
      disk: { value: { usedBytes: 600 * 4096, totalBytes: 1000 * 4096 } },
    })
  })
  it("says why for memory it can't read, and still reads the disk", () => {
    for (const [text, why] of [
      ["", "/proc/meminfo has no MemTotal"],
      [MEMINFO.replace(/MemAvailable.*\n/, ""), "/proc/meminfo has no MemAvailable"],
      [MEMINFO.replace("12000000", "17000000"), "makes no sense"],
      ["MemTotal: 0 kB\nMemAvailable: 0 kB\n", "makes no sense"],
    ] as const) {
      const h = readHardware(AT, from({ "/proc/meminfo": text }))
      expect(h.ram).toEqual({ why: expect.stringContaining(why) as string })
      expect(h.disk).toHaveProperty("value")
    }
  })
  it("says why for a disk that is in memory, has no size or can't be asked", () => {
    const gone = (): never => {
      throw new Error("not permitted")
    }
    for (const [more, why] of [
      [root({ memory: "tmpfs" }), "/ is on tmpfs, which is memory and not disk"],
      [root({ blocks: 0, bfree: 0 }), "makes no sense"],
      [root({ bfree: 1001 }), "makes no sense"],
      [{ root: gone }, "not permitted"],
    ] as const) {
      const h = readHardware(AT, from({}, more))
      expect(h.disk).toEqual({ why: expect.stringContaining(why) as string })
      expect(h.ram).toHaveProperty("value")
    }
  })
})

describe("the disk of another path", () => {
  const POOL = "/srv/pool"
  const fails = (code: string, path: string): never => {
    throw Object.assign(new Error(`${code}: made up, statfs '${path}'`), { code })
  }
  const apart = { blocks: 9000, bfree: 1000, bsize: 4096, memory: null, isOnRoot: false }
  const diskOf = (root: HardwareSource["root"], path = POOL) => hardwareReader(from({}, { root }), path)(AT)
  /** The reading as the file has it, which must pass whatever the path is. */
  const reasonOf = (h: Hardware): string | undefined => {
    const by = { name: "agent-fleets-collector", version: "0.0.0", platform: "linux" }
    const r = readingFrom(h, "press-shop", by)
    return hostReadingIn(JSON.parse(JSON.stringify(r)), "press-shop", AT).orThrow().missing.disk
  }
  const REASONS = [
    [(path: string) => fails("ENOENT", path), "the path given for the disk is not there"],
    [(path: string) => fails("EACCES", path), "the path given for the disk can't be read (EACCES)"],
    [
      () => ({ ...apart, isOnRoot: true }),
      "the path given for the disk is on the system's own disk, so what belongs there may not be mounted",
    ],
    [() => ({ ...apart, memory: "tmpfs" }), "the path given for the disk is on tmpfs, which is memory and not disk"],
  ] as const

  it("is asked for by that path, and by `/` when none is given", () => {
    const asked: string[] = []
    const root = (path: string) => (asked.push(path), apart)
    expect(diskOf(root).disk).toEqual({ value: { usedBytes: 8000 * 4096, totalBytes: 9000 * 4096 } })
    hardwareReader(from({}, { root }))(AT)
    readHardware(AT, from({}, { root }))
    expect(asked).toEqual([POOL, "/", "/"])
  })
  it("is null with its reason when the path is absent, not mounted or in memory, and the rest is still read", () => {
    for (const [root, why] of REASONS) {
      const h = diskOf(root)
      expect([h.disk, reasonOf(h)]).toEqual([{ why }, why])
      expect([h.cpu, h.ram].every((got) => "value" in got)).toBe(true)
    }
  })
  it("is null when the source doesn't say which device it is on", () => {
    const { isOnRoot: _, ...silent } = apart
    expect(diskOf(() => silent).disk).toEqual({ why: REASONS[2][1] })
  })
  it("has the same reason for a path of 4,096 bytes with odd signs in it", () => {
    const start = "/a b%$'\"\\<é>/"
    const path = start + "x".repeat(4096 - Buffer.byteLength(start))
    expect(Buffer.byteLength(path)).toBe(4096)
    for (const [root, why] of REASONS) expect(reasonOf(diskOf(root, path))).toBe(why)
  })
  it("is looked for anew each time", () => {
    let isMounted = false
    const read = hardwareReader(from({}, { root: () => ({ ...apart, isOnRoot: !isMounted }) }), POOL)
    expect(read(AT).disk).toHaveProperty("why")
    isMounted = true
    expect(read(AT + 1000).disk).toHaveProperty("value")
    isMounted = false
    expect(read(AT + 2000).disk).toHaveProperty("why")
  })
})

describe("whether it runs inside another machine", () => {
  const guest = (files: Readonly<Record<string, string>>) => readHardware(AT, from(files)).guest
  it("knows WSL by its kernel, and other virtual machines by a processor flag", () => {
    for (const release of ["6.6.1-microsoft-standard-WSL2", "4.4.0-19041-Microsoft", "6.6.1-custom-wsl2"])
      expect([release, guest({ "/proc/sys/kernel/osrelease": release })]).toEqual([release, { value: true }])
    expect(guest({ "/proc/cpuinfo": "flags\t\t: fpu hypervisor sse2\n" })).toEqual({ value: true })
    expect(guest({ "/proc/cpuinfo": "model name\t: hypervisor\nflags\t\t: fpu\n" })).toEqual({ value: false })
  })
  it("reads nothing when it can't tell, or when it isn't Linux", () => {
    const blind = from({}, { text: (path) => (path === "/proc/meminfo" ? MEMINFO : from().text("/nope")) })
    const why = { why: "there is no /nope" }
    expect(readHardware(AT, blind)).toMatchObject({ guest: why, cpu: why, ram: why, disk: why })
    const other = { why: "hardware is read on Linux only, and this is darwin" }
    expect(readHardware(AT, from({}, { platform: "darwin" }))).toMatchObject({
      ...{ guest: other, cpu: other, ram: other, disk: other },
    })
  })
})

/** One processor for each pair of socket and core. */
const cpuinfo = (at: ReadonlyArray<readonly [socket: number, core: number]>, mhz = "2900.000"): string =>
  at
    .map(([socket, core], i) =>
      [
        ...[`processor\t: ${i}`, "model name\t: Acme  Press 9000 "],
        ...[`cpu MHz\t\t: ${mhz}`, `physical id\t: ${socket}`, `core id\t\t: ${core}`, "flags\t\t: fpu", ""],
      ].join("\n"),
    )
    .join("\n")
const MAX_FREQ = "/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq"
const cpuOf = (h: Hardware) => {
  if ("why" in h.cpu) throw new Error(h.cpu.why)
  return h.cpu.value
}

describe("which processor it is", () => {
  const chip = (files: Readonly<Record<string, string>>) => cpuOf(readHardware(AT, from(files)))
  it("counts threads and cores apart, over every socket", () => {
    const pairs = [0, 1].flatMap((socket) => [0, 1, 0, 1].map((core) => [socket, core] as const))
    expect(chip({ "/proc/cpuinfo": cpuinfo(pairs) })).toMatchObject({
      threads: 8,
      cores: { value: 4 },
      model: { value: "Acme Press 9000" },
    })
  })
  it("takes the top speed when the system gives one, and else the speed it reports", () => {
    const files = { "/proc/cpuinfo": cpuinfo([[0, 0]]) }
    expect(chip({ ...files, [MAX_FREQ]: "4900000\n" }).clock).toEqual({ value: { mhz: 4900, basis: "max" } })
    expect(chip(files).clock).toEqual({ value: { mhz: 2900, basis: "reported" } })
    expect(chip({ ...files, [MAX_FREQ]: "0\n" }).clock).toEqual({ value: { mhz: 2900, basis: "reported" } })
  })
  it("says why for each part it can't tell, and still counts the threads", () => {
    const { threads, cores, model, clock } = chip({ "/proc/cpuinfo": "processor\t: 0\nprocessor\t: 1\n" })
    expect(threads).toBe(2)
    expect([cores, model, clock]).toEqual([
      { why: "/proc/cpuinfo doesn't say which core each thread is on" },
      { why: "/proc/cpuinfo has no model name" },
      { why: "the system gives no speed for it" },
    ])
    expect(chip({ "/proc/cpuinfo": cpuinfo([[0, 0]], "0.000") }).clock).toHaveProperty("why")
    const half = `${cpuinfo([[0, 0]])}\nprocessor\t: 1\n`
    expect(chip({ "/proc/cpuinfo": half }).cores).toHaveProperty("why")
  })
  it("is not read when no processor is listed, and the rest still is", () => {
    const h = readHardware(AT, from({ "/proc/cpuinfo": "flags\t\t: fpu\n" }))
    expect(h.cpu).toEqual({ why: "/proc/cpuinfo lists no processor" })
    expect(h.ram).toHaveProperty("value")
  })
})

describe("an ARM processor, which cpuinfo says less of", () => {
  /** Made up, in the format that a small board's kernel prints. */
  const ARM = [0, 1, 2, 3]
    .map((n) => [`processor\t: ${n}`, "BogoMIPS\t: 100.00", "Features\t: fp asimd", "CPU part\t: 0x000", ""].join("\n"))
    .concat("Hardware\t: ACME0000\nRevision\t: zz0000\nSerial\t\t: 0000000000000000\nModel\t\t: Acme Pocket Board\n")
    .join("\n")
  const topology = (name: string, lists: ReadonlyArray<string>): Readonly<Record<string, string>> =>
    Object.fromEntries(lists.map((list, n) => [`/sys/devices/system/cpu/cpu${n}/topology/${name}`, list]))
  const chip = (files: Readonly<Record<string, string>>) =>
    cpuOf(readHardware(AT, from({ "/proc/cpuinfo": ARM, ...files })))
  const NO_CORES = { why: "/proc/cpuinfo doesn't say which core each thread is on" }
  const one = ["0\n", "1\n", "2\n", "3\n"]

  it("has its cores counted by the threads that share one", () => {
    expect(chip(topology("core_cpus_list", one))).toMatchObject({ threads: 4, cores: { value: 4 } })
    expect(chip(topology("core_cpus_list", ["0-1\n", "0-1\n", "2-3\n", "2-3\n"])).cores).toEqual({ value: 2 })
  })
  it("is asked by the older name where the newer one is absent", () => {
    expect(chip(topology("thread_siblings_list", one)).cores).toEqual({ value: 4 })
    const both = {
      ...topology("thread_siblings_list", ["0-3", "0-3", "0-3", "0-3"]),
      ...topology("core_cpus_list", one),
    }
    expect(chip(both).cores).toEqual({ value: 4 })
  })
  it("has no count of cores when even one thread can't be placed", () => {
    expect(chip(topology("core_cpus_list", one.slice(0, 3))).cores).toEqual(NO_CORES)
    expect(chip(topology("core_cpus_list", ["0", "1", "2", "\n"])).cores).toEqual(NO_CORES)
    expect(chip({}).cores).toEqual(NO_CORES)
  })
  it("is told by its board's name, without the NUL at its end", () => {
    const model = (name: string) => chip({ "/proc/device-tree/model": name }).model
    expect(model("Acme  Pocket Board 4\0")).toEqual({ value: "Acme Pocket Board 4" })
    expect([model("\0"), chip({}).model]).toEqual([
      { why: "/proc/cpuinfo has no model name" },
      { why: "/proc/cpuinfo has no model name" },
    ])
  })
  it("never has its serial number, revision or hardware code told", () => {
    const files = { "/proc/cpuinfo": ARM, ...topology("core_cpus_list", one), "/proc/device-tree/model": "Acme\0" }
    const said = JSON.stringify(readHardware(AT, from(files)))
    expect(said).toContain('"Acme"')
    for (const secret of ["0000000000000000", "ACME0000", "zz0000", "Serial", "Revision", "Hardware"])
      expect(said).not.toContain(secret)
  })
  it("leaves a processor that cpuinfo knows as it was, and opens none of those files", () => {
    const asked: string[] = []
    const files = {
      "/proc/cpuinfo": cpuinfo([
        [0, 0],
        [0, 0],
      ]),
      ...topology("core_cpus_list", ["0", "1"]),
      "/proc/device-tree/model": "Acme Pocket Board\0",
    }
    const source = from(files)
    const known = cpuOf(readHardware(AT, { ...source, text: (path) => (asked.push(path), source.text(path)) }))
    expect(known).toMatchObject({ cores: { value: 1 }, model: { value: "Acme Press 9000" } })
    expect(asked.filter((path) => /topology|device-tree/.test(path))).toEqual([])
  })
})

describe("how busy the processor is", () => {
  /** Reads once for each step, and gives what each reading said. */
  const readings = (...steps: ReadonlyArray<readonly [ms: number, stat: string]>) => {
    let stat = ""
    const read = hardwareReader(from({}, { text: (path) => (path === "/proc/stat" ? stat : from().text(path)) }))
    return steps.map(([ms, text]) => {
      stat = text
      return cpuOf(read(AT + ms)).busy
    })
  }
  const line = (...fields: ReadonlyArray<number>): string => `cpu  ${fields.join(" ")}\ncpu0 1 2 3 4\nintr 5\n`
  const START = line(1000, 0, 1000, 8000, 0, 0, 0, 0, 0, 0)
  const NOT_YET = { value: null }

  it("takes two readings, and the first says nothing", () => {
    // 100 ticks: 20 user, 5 system, 65 idle, 10 waiting for a disk.
    const next = line(1020, 0, 1005, 8065, 10, 0, 0, 0, 0, 0)
    expect(readings([0, START], [1000, next])).toEqual([NOT_YET, { value: { percent: 25, at: AT + 1000 } }])
  })
  it("measures from the reading before, and not from the first", () => {
    const steps = readings(
      [0, START],
      [1000, line(1100, 0, 1000, 8000, 0, 0, 0, 0)],
      [2000, line(1100, 0, 1000, 8100, 0, 0, 0, 0)],
    )
    expect(steps.slice(1)).toEqual([
      { value: { percent: 100, at: AT + 1000 } },
      { value: { percent: 0, at: AT + 2000 } },
    ])
  })
  it("doesn't count a guest's time twice, since it is in user time already", () => {
    const next = line(1050, 0, 1000, 8050, 0, 0, 0, 0, 50, 0)
    expect(readings([0, START], [1000, next])[1]).toEqual({ value: { percent: 50, at: AT + 1000 } })
  })
  it("waits for a gap that is long enough, and until then keeps what it had, with its own time", () => {
    const [a, b] = [line(1050, 0, 1000, 8050, 0), line(1060, 0, 1000, 8050, 0)]
    expect(readings([0, START], [249, a], [250, a], [300, b])).toEqual([
      NOT_YET,
      NOT_YET,
      { value: { percent: 50, at: AT + 250 } },
      { value: { percent: 50, at: AT + 250 } },
    ])
  })
  it("starts again when the gap is over a minute, since that is not how busy it is now", () => {
    const [a, b] = [line(1050, 0, 1000, 8050, 0), line(1060, 0, 1000, 8140, 0)]
    expect(readings([0, START], [60_000, a])[1]).toHaveProperty("value.percent", 50)
    expect(readings([0, START], [60_001, a], [61_001, b]).slice(1)).toEqual([
      NOT_YET,
      { value: { percent: 10, at: AT + 61_001 } },
    ])
  })
  it("starts again when the counters or the clock go back, or the counters stand still", () => {
    const next = line(1050, 0, 1000, 8050, 0)
    expect(readings([0, START], [1000, line(1, 0, 1, 8, 0)], [2000, line(2, 0, 1, 11, 0)])).toEqual([
      NOT_YET,
      NOT_YET,
      { value: { percent: 25, at: AT + 2000 } },
    ])
    expect(readings([0, START], [1000, START])[1]).toEqual(NOT_YET)
    expect(readings([0, START], [-1000, next])[1]).toEqual(NOT_YET)
    // What was measured before that is no longer kept.
    expect(readings([0, START], [1000, next], [500, line(1060, 0, 1000, 8060, 0)]).at(-1)).toEqual(NOT_YET)
    expect(readings([0, START], [1000, next], [2000, line(1, 0, 1, 8, 0)]).at(-1)).toEqual(NOT_YET)
  })
  it("stays from 0 to 100 when the idle count goes back, which the kernel allows", () => {
    expect(readings([0, START], [1000, line(1100, 0, 1000, 7990, 0)])[1]).toHaveProperty("value.percent", 100)
    expect(readings([0, START], [1000, line(990, 0, 1000, 8100, 0)])[1]).toHaveProperty("value.percent", 0)
  })
  it("says why when the counters can't be read, and still knows the threads", () => {
    for (const text of ["", "cpu0 1 2 3 4 5\n", "cpu  1 2 3\n", "cpu  1 2 x 4 5\n"]) {
      const [busy] = readings([0, text])
      expect([text, busy]).toEqual([text, { why: "/proc/stat has no count of processor time" }])
    }
    expect(cpuOf(readHardware(AT, from({ "/proc/stat": "" }))).threads).toBe(1)
  })
  it("keeps each reader's own memory", () => {
    const files = from()
    const [a, b] = [hardwareReader(files), hardwareReader(files)]
    a(AT)
    expect(cpuOf(b(AT + 1000)).busy).toEqual(NOT_YET)
    expect(cpuOf(readHardware(AT + 2000, files)).busy).toEqual(NOT_YET)
  })
})

describe("this machine", () => {
  it.runIf(process.platform === "linux")("can be read, under its own name", () => {
    const h = readHardware(AT)
    expect(h).toMatchObject({
      at: AT,
      host: hostname().toLowerCase(),
      guest: { value: expect.any(Boolean) as boolean },
    })
    if ("why" in h.ram) throw new Error(h.ram.why)
    expect(h.ram.value.usedBytes).toBeGreaterThan(0)
    expect(cpuOf(h).threads).toBeGreaterThan(0)
    expect(cpuOf(h).busy).toEqual({ value: null })
  })
  it("is read without a program, a write or a wait", () => {
    const text = readFileSync("src/hardware.ts", "utf8")
    expect(text).not.toMatch(/child_process|writeFile|appendFile|mkdir|setInterval|setTimeout|Date\.now/)
  })
})
