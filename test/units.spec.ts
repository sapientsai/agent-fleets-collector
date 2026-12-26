import { spawnSync } from "node:child_process"
import { mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"

import { Option } from "functype"
import { describe, expect, it, vi } from "vitest"

import { LAUNCHD_LABEL, SYSTEMD_UNIT, unitHints, type UnitKind, type UnitOptions, unitText } from "../src/units"
import { temp } from "./fixture"

// Each run starts Node, which a busy machine can take seconds for.
vi.setConfig({ testTimeout: 60_000 })

const BOX: UnitOptions = {
  ...{ node: "/opt/node/bin/node", cli: "/opt/fleet-collect/dist/cli.js", home: "/home/someone" },
  ...{ host: Option.none(), out: Option.none() },
}
const textOf = (kind: UnitKind, more: Partial<UnitOptions> = {}): string =>
  unitText(kind, { ...BOX, ...more }).orThrow((e) => e)
/** Each sign that one of the two files treats as its own. */
const ODD = "a b%h$HOME${HOME}$$&amp;<c>d"

const SYSTEMD = `# Made by \`fleet-collect units\`. Make it again rather than edit it.
[Unit]
Description=fleet-collect: write this machine's hardware to a file

[Service]
ExecStart="/opt/node/bin/node" "/opt/fleet-collect/dist/cli.js" "collect" "--watch"
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target`
const LAUNCHD = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Made by "fleet-collect units". Make it again rather than edit it. -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>io.github.sapientsai.agent-fleets-collector</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/node/bin/node</string>
    <string>/opt/fleet-collect/dist/cli.js</string>
    <string>collect</string>
    <string>--watch</string>
    <string>--host</string>
    <string>box-a</string>
    <string>--out</string>
    <string>/srv/box-a.json</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardErrorPath</key>
  <string>/home/someone/Library/Logs/agent-fleets-collector.log</string>
</dict>
</plist>`

describe("the text of a unit", () => {
  it("is this for systemd", () => {
    expect(textOf("systemd")).toBe(SYSTEMD)
    expect(textOf("systemd", { host: Option("box-a"), out: Option("/srv/box-a.json") })).toBe(
      SYSTEMD.replace('"--watch"', '"--watch" "--host" "box-a" "--out" "/srv/box-a.json"'),
    )
  })
  it("is this for launchd", () => {
    expect(textOf("launchd", { host: Option("box-a"), out: Option("/srv/box-a.json") })).toBe(LAUNCHD)
    expect(textOf("launchd")).toBe(LAUNCHD.replace(/ {4}<string>--host[^]*box-a\.json<\/string>\n/, ""))
  })
  it("keeps every sign in a path as it is for systemd, which takes a doubled dollar in an argument only", () => {
    const text = textOf("systemd", { node: `/${ODD}/node`, cli: `/${ODD}/cli.js`, out: Option(`/${ODD}/box-a.json`) })
    const [asPath, asArgument] = ["a b%%h$HOME${HOME}$$&amp;<c>d", "a b%%h$$HOME$${HOME}$$$$&amp;<c>d"]
    expect(text).toContain(
      `\nExecStart="/${asPath}/node" "/${asArgument}/cli.js" "collect" "--watch" "--out" "/${asArgument}/box-a.json"\n`,
    )
  })
  it("keeps every sign in a path as it is for launchd", () => {
    const text = textOf("launchd", {
      ...{ node: `/${ODD}/node`, cli: `/${ODD}/cli.js`, home: `/${ODD}`, out: Option(`/${ODD}/box-a.json`) },
    })
    const odd = "a b%h$HOME${HOME}$$&amp;amp;&lt;c&gt;d"
    for (const path of ["node", "cli.js", "Library/Logs/agent-fleets-collector.log", "box-a.json"])
      expect(text).toContain(`<string>/${odd}/${path}</string>`)
  })
  it("names another disk only when one is given, after the file, with every sign kept", () => {
    const more = { out: Option("/srv/box-a.json"), diskPath: Option(`/${ODD}`) }
    expect(textOf("systemd", more)).toContain(
      '"--watch" "--out" "/srv/box-a.json" "--disk-path" "/a b%%h$$HOME$${HOME}$$$$&amp;<c>d"\n',
    )
    expect(textOf("launchd", more)).toContain(`    <string>/srv/box-a.json</string>
    <string>--disk-path</string>
    <string>/a b%h$HOME\${HOME}$$&amp;amp;&lt;c&gt;d</string>
  </array>`)
    for (const kind of ["systemd", "launchd"] as const)
      expect(textOf(kind, { diskPath: Option.none() })).toBe(textOf(kind))
  })
  it.each(["systemd", "launchd"] as const)(
    "is refused for %s when a value could end its line or its quotes",
    (kind) => {
      for (const bad of ['"', "\\", "\n", "\r", "\t", "\0", "\u001b", "\u007f", "\u0085"])
        for (const [more, what] of [
          [{ node: `/a${bad}b` }, "the path of Node"],
          [{ cli: `/a${bad}b` }, "the path of this program"],
          [{ home: `/a${bad}b` }, "the path of the home folder"],
          [{ host: Option(`a${bad}b`) }, "--host"],
          [{ out: Option(`/a${bad}b`) }, "--out"],
          [{ diskPath: Option(`/a${bad}b`) }, "--disk-path"],
        ] as const) {
          const why = unitText(kind, { ...BOX, ...more }).fold(
            (e) => e.message,
            () => "taken",
          )
          expect(why).toBe(`${what} has a quote, a backslash or a control character in it, and a unit can't hold that`)
        }
    },
  )
  it("is refused for systemd when Node's path has a single quote, which systemd doesn't run", () => {
    const more = { ...BOX, node: "/it's/node" }
    expect(
      unitText("systemd", more).fold(
        (e) => e.message,
        () => "taken",
      ),
    ).toBe("the path of Node has a single quote in it, and systemd can't run that")
    expect(unitText("launchd", more).isRight()).toBe(true)
  })
})

describe("what is said beside it", () => {
  const PATHS =
    "it names this Node and this program by their full paths, so make it again after you update or move either"
  it("says where to save it and how to start it", () => {
    expect(unitHints("systemd", BOX.cli, "linux")).toEqual([
      "save it as ~/.config/systemd/user/fleet-collect.service, then run: systemctl --user daemon-reload && systemctl --user enable --now fleet-collect.service",
      "to keep it running while you are logged out, run: loginctl enable-linger",
      PATHS,
    ])
    const plist = "~/Library/LaunchAgents/io.github.sapientsai.agent-fleets-collector.plist"
    expect(unitHints("launchd", BOX.cli, "darwin")).toEqual([
      `save it as ${plist}, then run: launchctl bootstrap gui/$(id -u) ${plist}`,
      PATHS,
    ])
  })
  it("warns of a program in a cache", () => {
    const why = "this program runs from a cache that can be emptied at any time; install it first, and make this again"
    for (const dir of ["/home/someone/.npm/_npx/0a1b", "/home/someone/.cache/pnpm/dlx/0a1b"])
      expect(unitHints("systemd", `${dir}/node_modules/agent-fleets-collector/dist/cli.js`, "linux")).toContain(why)
    expect(unitHints("systemd", "/opt/my_npx/dlx-tools/cli.js", "linux")).not.toContain(why)
  })
  it("warns when it is for another system", () => {
    const why = (name: string) =>
      `this file is for ${name}, and this machine is not; make it on the machine that will run it`
    expect(unitHints("launchd", BOX.cli, "linux").at(-1)).toBe(why("macOS"))
    expect(unitHints("systemd", BOX.cli, "darwin").at(-1)).toBe(why("Linux"))
  })
})

describe("fleet-collect units", () => {
  const run = (args: ReadonlyArray<string>, home = temp()) => {
    const { status, stdout, stderr } = spawnSync(
      process.execPath,
      ["--import", "tsx", "src/cli.ts", "units", ...args],
      { encoding: "utf8", env: { ...process.env, HOME: home }, timeout: 15_000, killSignal: "SIGKILL" },
    )
    return { status, stdout, stderr }
  }
  it.each(["systemd", "launchd"] as const)(
    "prints the text for %s only, says the rest on stderr, and writes nothing",
    (kind) => {
      const home = temp()
      const got = run([`--${kind}`, "--host", "box-a", "--out", "box-a.json"], home)
      const cli = resolve("src/cli.ts")
      const more = { node: process.execPath, cli, home, host: Option("box-a"), out: Option(resolve("box-a.json")) }
      const hints = unitHints(kind, cli, process.platform).map((hint) => `fleet-collect: ${hint}\n`)
      expect(got).toEqual({ status: 0, stdout: `${textOf(kind, more)}\n`, stderr: hints.join("") })
      expect(readdirSync(home)).toEqual([])
    },
  )
  it.each(["systemd", "launchd"] as const)("puts another disk's path in the text for %s", (kind) => {
    const home = temp()
    const got = run([`--${kind}`, "--host", "box-a", "--disk-path", `/${ODD}/`], home)
    const more = {
      node: process.execPath,
      cli: resolve("src/cli.ts"),
      home,
      host: Option("box-a"),
      diskPath: Option(`/${ODD}`),
    }
    expect([got.status, got.stdout]).toEqual([0, `${textOf(kind, more)}\n`])
  })
  it("gives 2 and prints no text for a wrong command", () => {
    for (const [args, why] of [
      [[], "units takes one of --launchd and --systemd"],
      [["--launchd", "--systemd"], "units takes one of --launchd and --systemd"],
      [
        ["--systemd", "--host", "Box A"],
        "--host must be small letters, digits, dots, dashes and underscores, and at most 63 of them",
      ],
      [["--systemd", "--out", ""], "--out needs a file"],
      [
        ["--launchd", "--host", "box-a", "--out", 'a"b.json'],
        "--out has a quote, a backslash or a control character in it, and a unit can't hold that",
      ],
      [["--systemd", "--host", "box-a", "--disk-path", "pool"], "--disk-path must be a full path, such as /srv"],
      [
        ["--systemd", "--host", "box-a", "--disk-path", '/a"b'],
        "--disk-path has a quote, a backslash or a control character in it, and a unit can't hold that",
      ],
    ] as const)
      expect(run(args)).toEqual({ status: 2, stdout: "", stderr: `fleet-collect: ${why}\n` })
    for (const option of ["--out-dir", "--interval-ms"]) {
      const got = run(["--systemd", option, "1"])
      expect([got.status, got.stdout]).toEqual([2, ""])
      expect(got.stderr).toContain(`Unknown option '${option}'`)
    }
  })
})

describe("the module", () => {
  it("can't run a program or write a file, because it needs only functype", () => {
    const text = readFileSync("src/units.ts", "utf8")
    expect([...text.matchAll(/^(?:import|export) .* from (.*)$/gm)].map((m) => m[1])).toEqual(['"functype"'])
    // Nor by any other way in.
    expect(text).not.toMatch(
      /import\s*\(|import\s*"|require|getBuiltinModule|process\.|globalThis|child_process|"node:/,
    )
  })
})

// The systems' own programs, where they are there. Neither installs or starts anything.
const answers = (program: string, args: ReadonlyArray<string>): boolean =>
  spawnSync(program, args, { timeout: 15_000 }).status === 0
describe("what the system says of it", () => {
  it.runIf(process.platform === "darwin")("is good for plutil, and it reads back what went in", () => {
    const path = join(temp(), `${LAUNCHD_LABEL}.plist`)
    const args = [`/${ODD}/node`, `/${ODD}/cli.js`, "collect", "--watch", "--out", `/${ODD}/box-a.json`]
    writeFileSync(path, textOf("launchd", { node: args[0]!, cli: args[1]!, home: `/${ODD}`, out: Option(args[5]!) }))
    const lint = spawnSync("/usr/bin/plutil", ["-lint", path], { encoding: "utf8" })
    expect([lint.status, lint.stdout]).toEqual([0, `${path}: OK\n`])
    const read = spawnSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", path], { encoding: "utf8" })
    expect(JSON.parse(read.stdout)).toEqual({
      ...{ Label: LAUNCHD_LABEL, ProgramArguments: args, RunAtLoad: true, KeepAlive: true, ProcessType: "Background" },
      StandardErrorPath: `/${ODD}/Library/Logs/agent-fleets-collector.log`,
    })
  })
  it.runIf(answers("systemd-analyze", ["--version"]))(
    "is good for systemd, which finds the program by an odd path",
    () => {
      const dir = temp()
      const odd = join(dir, ODD)
      mkdirSync(odd)
      symlinkSync(process.execPath, join(odd, "node"))
      const path = join(dir, SYSTEMD_UNIT)
      writeFileSync(
        path,
        textOf("systemd", { node: join(odd, "node"), cli: join(odd, "cli.js"), out: Option(join(odd, "x")) }),
      )
      // It wants a folder for what runs now, which a build machine may not have.
      const env = { ...process.env, XDG_RUNTIME_DIR: temp() }
      const got = spawnSync("systemd-analyze", ["verify", "--user", path], { encoding: "utf8", env })
      expect(got.stderr).not.toContain(SYSTEMD_UNIT)
      expect(got.status).toBe(0)
    },
  )
})
