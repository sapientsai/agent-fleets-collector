import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterAll } from "vitest"

import type { Hardware } from "../src/hardware"

const made: Array<string> = []
afterAll(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 3 })))
/** A folder of its own, gone when the test file is done. */
export const temp = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-collect-test-"))
  made.push(dir)
  return dir
}

/** A machine that is not there. */
export const hardwareAt = (at: number): Hardware => ({
  ...{ at, host: "press-shop", guest: { value: false } },
  cpu: {
    value: {
      ...{ threads: 16, cores: { value: 8 }, model: { value: "Acme Press 9000" } },
      ...{ clock: { value: { mhz: 4900, basis: "max" } }, busy: { value: { percent: 40, at } } },
    },
  },
  ram: { value: { usedBytes: 6_000_000_000, totalBytes: 16_000_000_000 } },
  disk: { value: { usedBytes: 0, totalBytes: 500_000_000_000 } },
})
