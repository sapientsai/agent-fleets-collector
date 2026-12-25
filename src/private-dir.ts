import { mkdirSync } from "node:fs"

/** A folder that only its owner can open. */
export const makePrivateDir = (dir: string): void => {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
}
