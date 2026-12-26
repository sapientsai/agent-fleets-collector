/** Filesystems that are in memory, and on no disk. */
import { Map } from "functype"

/** Filesystems that live in memory. What a job writes there counts toward its memory, not its disk. */
export const IN_MEMORY = Map.of<number, string>([0x01021994, "tmpfs"], [0x858458f6, "ramfs"])
