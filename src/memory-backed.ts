/** Whether a path is on a disk at all. */
import { existsSync, statfsSync } from "node:fs"
import { dirname } from "node:path"

import { Map, type Option } from "functype"

/** Filesystems that live in memory. What a job writes there counts toward its memory, not its disk. */
export const IN_MEMORY = Map.of<number, string>([0x01021994, "tmpfs"], [0x858458f6, "ramfs"])

/** The path, or the closest folder above it that exists. */
export const nearest = (path: string): string =>
  existsSync(path) || dirname(path) === path ? path : nearest(dirname(path))
/** The kind of memory-backed filesystem a path is on. None when it is on a real disk. */
export const memoryBacked = (path: string): Option<string> => IN_MEMORY.get(statfsSync(nearest(path)).type)
