/**
 * `fleet-collect units`: the text of a systemd unit or a launchd agent that keeps `collect --watch` running. Pure: it runs nothing
 * and writes nothing. Saving the text and starting it are its owner's own steps.
 */
import { Either, Left, None, Option, Right } from "functype"

export type UnitKind = "launchd" | "systemd"
export const SYSTEMD_UNIT = "fleet-collect.service"
export const LAUNCHD_LABEL = "io.github.sapientsai.agent-fleets-collector"

export type UnitOptions = {
  /** This Node and this program, by their full paths. A service has no `PATH` to find them with. */
  readonly node: string
  readonly cli: string
  readonly home: string
  /** Checked already, as the host of a reading is. */
  readonly host: Option<string>
  /** By its full path. */
  readonly out: Option<string>
  /** By its full path. Left out, the unit doesn't name one. */
  readonly diskPath?: Option<string>
}

/** Neither kind of file can hold all of these as they are. So they are refused, and not told, since they could move a cursor. */
const plain = (what: string, text: string): Either<Error, string> =>
  /[\p{Cc}"\\]/u.test(text)
    ? Left(new Error(`${what} has a quote, a backslash or a control character in it, and a unit can't hold that`))
    : Right(text)
/** systemd runs no program that has a single quote in its path. launchd does. */
const runnable = (kind: UnitKind, node: string): Either<Error, string> =>
  kind === "systemd" && node.includes("'")
    ? Left(new Error("the path of Node has a single quote in it, and systemd can't run that"))
    : plain("the path of Node", node)

/** systemd takes `$$` for a dollar in an argument, but not in the path of the program, which it uses as it is. */
const quotedPath = (text: string): string => `"${text.replaceAll("%", "%%")}"`
const quoted = (text: string): string => quotedPath(text).replaceAll("$", () => "$$")

const systemdText = (node: string, args: ReadonlyArray<string>): string =>
  `# Made by \`fleet-collect units\`. Make it again rather than edit it.
[Unit]
Description=fleet-collect: write this machine's hardware to a file

[Service]
ExecStart=${[quotedPath(node), ...args.map(quoted)].join(" ")}
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target`

const xml = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")

const launchdText = (home: string, args: ReadonlyArray<string>): string =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Made by "fleet-collect units". Make it again rather than edit it. -->
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join("\n")}
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ProcessType</key>
  <string>Background</string>
  <key>StandardErrorPath</key>
  <string>${xml(`${home}/Library/Logs/agent-fleets-collector.log`)}</string>
</dict>
</plist>`

/** The text of the file, or why there can't be one. */
export const unitText = (
  kind: UnitKind,
  { node, cli, home, host, out, diskPath = None() }: UnitOptions,
): Either<Error, string> =>
  Either.sequence([
    runnable(kind, node),
    plain("the path of this program", cli),
    plain("the path of the home folder", home),
    plain(
      "--host",
      host.getOrElse(() => ""),
    ),
    plain(
      "--out",
      out.getOrElse(() => ""),
    ),
    plain(
      "--disk-path",
      diskPath.getOrElse(() => ""),
    ),
  ]).map(() => {
    const args = [
      ...[cli, "collect", "--watch"],
      ...host.toArray().flatMap((h) => ["--host", h]),
      ...out.toArray().flatMap((o) => ["--out", o]),
      ...diskPath.toArray().flatMap((d) => ["--disk-path", d]),
    ]
    return kind === "systemd" ? systemdText(node, args) : launchdText(home, [node, ...args])
  })

const STEPS: Readonly<Record<UnitKind, ReadonlyArray<string>>> = {
  systemd: [
    `save it as ~/.config/systemd/user/${SYSTEMD_UNIT}, then run: systemctl --user daemon-reload && systemctl --user enable --now ${SYSTEMD_UNIT}`,
    "to keep it running while you are logged out, run: loginctl enable-linger",
  ],
  launchd: [
    `save it as ~/Library/LaunchAgents/${LAUNCHD_LABEL}.plist, then run: launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/${LAUNCHD_LABEL}.plist`,
  ],
}
const SYSTEM: Readonly<Record<UnitKind, readonly [platform: string, name: string]>> = {
  systemd: ["linux", "Linux"],
  launchd: ["darwin", "macOS"],
}
/** What to do with the text, and what could stop it from working later. */
export const unitHints = (kind: UnitKind, cli: string, platform: string): ReadonlyArray<string> => {
  const [needed, name] = SYSTEM[kind]
  return [
    ...STEPS[kind],
    "it names this Node and this program by their full paths, so make it again after you update or move either",
    ...Option(/[/](?:_npx|dlx)[/]/.exec(cli))
      .map(
        () => "this program runs from a cache that can be emptied at any time; install it first, and make this again",
      )
      .toArray(),
    ...(platform === needed
      ? []
      : [`this file is for ${name}, and this machine is not; make it on the machine that will run it`]),
  ]
}
