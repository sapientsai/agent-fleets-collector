/** Two shapes that a host reading and its readers share. */
import type { Wire } from "functype"

/** Why a field is null, by field name. */
export type Missing = Readonly<Record<string, string>>
/** One graphics card. A null has its reason in this `missing`. */
export type GpuCard = Wire<{
  readonly name: string | null
  readonly memoryTotalBytes: number | null
  readonly memoryUsedBytes: number | null
  /** The share of the time that something ran on it, and not how much of it was used. */
  readonly busyPercent: number | null
  readonly missing: Missing
}>
