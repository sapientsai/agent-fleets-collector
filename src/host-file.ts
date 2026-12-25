/** Opens one host reading. Nothing is written. */
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs"

import { type Either, Left, type Option, Try } from "functype"

export const HOST_READING_MOST_BYTES = 64 * 1024

const refuse = (why: string): Either<Error, never> => Left(new Error(why))
export const codeOf = (e: Error): string => ("code" in e ? String(e.code) : e.name)
/** The system's own message has the path in it, so only its code is told. */
export const unreadable = (e: Error): Error => new Error(`it can't be read (${codeOf(e)})`)

/** All is asked of the open file, so it can't be another one by the time it is read. */
const readOpen = (fd: number, uid: Option<number>): Either<Error, unknown> => {
  const at = fstatSync(fd)
  if (!at.isFile()) return refuse("it is not a regular file")
  if (uid.exists((me) => me !== at.uid)) return refuse("it belongs to another user")
  if ((at.mode & 0o077) !== 0) return refuse("other users have rights to it; run chmod 600 on it")
  if (at.size > HOST_READING_MOST_BYTES) return refuse(`it is over ${HOST_READING_MOST_BYTES / 1024} KB`)
  return Try(() => JSON.parse(readFileSync(fd, "utf8")) as unknown).toEither(() => new Error("it is not JSON"))
}
/** One file as it is, parsed and not yet checked. It throws the system's own error, which `unreadable` tells without the path. */
export const readReadingFile = (path: string, uid: Option<number>): Either<Error, unknown> => {
  // Without "nonblock", a named pipe would wait for a writer, and the board with it.
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
  const read = Try(() => readOpen(fd, uid))
  closeSync(fd)
  return read.toEither((e) => e).flatMap((r) => r)
}
