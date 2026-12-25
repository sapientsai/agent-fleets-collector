/** The golden files, and what is refused before a file is read. Every name and size is made up. */
import { execFileSync } from "node:child_process"
import { chmodSync, copyFileSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { Option, Try } from "functype"
import { describe, expect, it } from "vitest"

import { readReadingFile, unreadable } from "../src/host-file"
import { hostReadingIn } from "../src/host-reading"
import { temp } from "./fixture"

const AT = 1_798_000_000_000
const GOLDEN = "test/fixtures/host-reading"
const parsed = (path: string): unknown => JSON.parse(readFileSync(path, "utf8"))
const GOOD = readFileSync(`${GOLDEN}/good/box-a.json`, "utf8")
const reasons = parsed(`${GOLDEN}/refused.json`) as Readonly<Record<string, string>>

const file = (text: string, mode = 0o600): string => {
  const path = join(temp(), "box-a.json")
  writeFileSync(path, text)
  chmodSync(path, mode)
  return path
}
const whyOf = (path: string, uid = process.getuid?.()): string =>
  Try(() => readReadingFile(path, Option(uid)))
    .toEither(unreadable)
    .flatMap((r) => r)
    .flatMap((v) => hostReadingIn(v, "box-a", AT))
    .fold(
      (e) => e.message,
      () => "taken",
    )

describe("the golden files", () => {
  it.each(readdirSync(`${GOLDEN}/good`))("takes %s, just as it is", (name) => {
    const v = parsed(`${GOLDEN}/good/${name}`)
    expect(hostReadingIn(v, name.replace(/\.json$/, ""), AT).orThrow()).toEqual(v)
  })
  it("has a reason for each refused one", () => {
    expect(readdirSync(`${GOLDEN}/refused`).toSorted()).toEqual(Object.keys(reasons).toSorted())
  })
  it.each(Object.entries(reasons))("refuses %s", (name, why) => {
    const path = join(temp(), "box-a.json")
    copyFileSync(`${GOLDEN}/refused/${name}/box-a.json`, path)
    chmodSync(path, 0o600)
    expect(whyOf(path)).toBe(why)
    // Nothing that is in the file, and no path.
    expect(whyOf(path)).not.toMatch(/hunter|secret|xxx|\/|\\/)
  })
})

describe("a file that is refused before it is read", () => {
  it("when others have any right to it", () => {
    for (const mode of [0o640, 0o620, 0o610, 0o604, 0o602, 0o601])
      expect(whyOf(file(GOOD, mode))).toBe("other users have rights to it; run chmod 600 on it")
  })
  it("when it belongs to another user", () => {
    expect(whyOf(file(GOOD), 1 + (process.getuid?.() ?? 0))).toBe("it belongs to another user")
  })
  it("when it is not JSON", () => {
    expect(whyOf(file("{ hunter"))).toBe("it is not JSON")
  })
  it("when it is over 64 KB, and not at that size", () => {
    expect(whyOf(file(GOOD.padEnd(65_536)))).toBe("taken")
    expect(whyOf(file(GOOD.padEnd(65_537)))).toBe("it is over 64 KB")
  })
  it("when it is a folder, a named pipe or a link to nothing", () => {
    const [dir, pipe, link] = [temp(), temp(), temp()].map((d) => join(d, "box-a.json")) as [string, string, string]
    mkdirSync(dir)
    expect(whyOf(dir)).toBe("it is not a regular file")
    execFileSync("mkfifo", ["-m", "600", pipe])
    expect(whyOf(pipe)).toBe("it is not a regular file")
    symlinkSync(join(link, "..", "gone"), link)
    expect(whyOf(link)).toBe("it can't be read (ENOENT)")
  })
})
