import { readdirSync, readFileSync } from "node:fs"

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
    const others = asked.filter((name) => !/^(?:node:|\.\/)/.test(name))
    expect([...new Set(others)].toSorted()).toEqual(["functype", "functype-log"])
  })
  it("puts its own name and version in each reading, and a reading can hold that name", () => {
    expect(COLLECTOR).toEqual({ name: pkg.name, version: pkg.version })
    expect(COLLECTOR.name).not.toContain("/")
  })
  it("answers to its own name too, so that npx finds it", () => {
    expect(pkg.bin).toEqual({ "fleet-collect": "dist/cli.js", "agent-fleets-collector": "dist/cli.js" })
  })
})
