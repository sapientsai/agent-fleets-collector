/** A value, or the reason why there is none. */
import { type Either, None, Option, Try } from "functype"

/** The first line of what went wrong. For a program that failed, that is what it said itself. */
export const says = (e: unknown): string => {
  const said = e instanceof Error && "stderr" in e ? String(e.stderr ?? "").trim() : ""
  return (said !== "" ? said : e instanceof Error ? e.message : String(e)).trim().split("\n")[0]!
}
export type Got<T> = { readonly value: T } | { readonly why: string }
/** What was got, or the first line of what went wrong. */
export const gotOf = <T>(e: Either<unknown, T>): Got<T> =>
  e.fold(
    (error): Got<T> => ({ why: says(error) }),
    (value): Got<T> => ({ value }),
  )
export const attempt = <T>(f: () => T): Got<T> => gotOf(Try(f).toEither((e) => e))
/** The same, for work that says itself what is wrong. Whatever it calls may still throw. */
export const tried = <T>(f: () => Either<Error, T>): Got<T> =>
  gotOf(
    Try(f)
      .toEither((e) => e)
      .flatMap((got) => got),
  )
/** The value of what was got, for code that has no use for the reason. */
export const valueIn = <T>(got: Got<T>): Option<T> => ("value" in got ? Option(got.value) : None())
