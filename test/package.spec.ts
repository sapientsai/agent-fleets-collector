import { spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { describe, expect, it } from "vitest"

import { COLLECTOR } from "../src/collect"

const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
  readonly name: string
  readonly version: string
  readonly bin: Readonly<Record<string, string>>
  readonly dependencies: Readonly<Record<string, string>>
}
describe("the package", () => {
  it("needs functype and functype-log to run, and nothing else", () => {
    expect(Object.keys(pkg.dependencies)).toEqual(["functype", "functype-log"])
    const asked = readdirSync("src").flatMap((f) =>
      [...readFileSync(`src/${f}`, "utf8").matchAll(/(?:from|import) "([^"]+)"/g)].map((m) => m[1]!),
    )
    const others = asked.filter((name) => !/^(?:node:|\.\/|\.\.\/package\.json$)/.test(name))
    expect([...new Set(others)].toSorted()).toEqual(["functype", "functype-log"])
  })
  it("is fleet-collector on npm", () => {
    expect(pkg.name).toBe("fleet-collector")
  })
  it("puts the collector's name, which is not npm's, and its own version in each reading", () => {
    expect(COLLECTOR).toEqual({ name: "agent-fleets-collector", version: pkg.version })
    expect(COLLECTOR.name).not.toContain("/")
  })
  it("has its version built in, and reads no file for it", () => {
    const home = mkdtempSync(join(tmpdir(), "fleet-collect-test-"))
    const run = (program: string, ...args: ReadonlyArray<string>) =>
      // As `pnpm run build` does it, so that this is what would be published.
      spawnSync(program, args, { encoding: "utf8", env: { ...process.env, NODE_ENV: "production" } })
    try {
      const dist = join(home, "dist")
      expect(run("node_modules/.bin/tsdown", "--out-dir", dist)).toMatchObject({ status: 0 })
      symlinkSync(resolve("node_modules"), join(home, "node_modules"))
      // Where the version was read from before.
      writeFileSync(join(home, "package.json"), '{ "type": "module", "version": "9.9.9" }')
      const built = readdirSync(dist).filter((f) => f.endsWith(".js"))
      expect(built).toContain("cli.js")
      expect(built.filter((f) => readFileSync(join(dist, f), "utf8").includes("package.json"))).toEqual([])
      const { stdout, stderr } = run(process.execPath, join(dist, "cli.js"), "collect", "--dry-run", "--host", "box-a")
      expect(stderr).toBe("")
      expect(JSON.parse(stdout)).toMatchObject({ collector: { version: pkg.version } })
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  }, 60_000)
  it("has one command and no other, so that npx finds it by the package's name", () => {
    expect(pkg.bin).toEqual({ "fleet-collect": "dist/cli.js" })
  })
})
