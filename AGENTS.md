# AGENTS.md

This file guides coding agents, and people, who work in this repository.

## What this is

`agent-fleets-collector` writes one machine's hardware to a small JSON file, and checks such files. Its command is `fleet-collect`. On npm it is `fleet-collector` (`npm i -g fleet-collector`), but `collector.name` in each reading stays `agent-fleets-collector`. README.md describes the commands and the file.

- `src/cli.ts` is the three commands, `collect`, `validate` and `units`. `src/index.ts` is what other programs may import.
- `src/host-reading.ts` is the file format and its rules, as pure functions. `src/host-file.ts` opens a file, with the checks on its size and rights.
- `src/hardware.ts` reads Linux, `src/collect-darwin.ts` reads macOS, and `src/gpu.ts` asks `nvidia-smi`. `src/collect.ts` puts them together and writes the file.
- `src/units.ts` is the text of the systemd and launchd files, as pure functions. It imports only `functype`, so it can't run a program or write a file, and a test checks that.
- `test/fixtures/host-reading/` holds the golden files. They are published with the package.

## Checks

```bash
pnpm install
pnpm run ci          # the one check: format, lint, types, tests and build. Changes nothing
pnpm validate        # the same, but fixes format and lint first
```

To run a part of the tests, call Vitest itself, because `pnpm test` always runs them all:

```bash
pnpm exec vitest run test/gpu.spec.ts   # one file
pnpm exec vitest run -t "golden files"  # by name
```

Type `pnpm run ci`. A bare `pnpm ci` is pnpm's own clean install, not this script.

It must pass on Node 24 and 26, on Linux and macOS. `.github/workflows/node.js.yml` runs all but Node 26 on macOS.

## Rules that keep the collector safe to run

- **It opens no port and sends nothing.** It runs no shell, and runs each program by its full path. The printed units set no `PATH`, so one that is found by name could fail there.
- **Only `functype` and `functype-log` are needed to run it.** A test fails on any other. Use Node's own modules for the rest.
- **The answer goes to stdout, with `console.log`. Everything else goes through `log` in `src/log.ts`,** which writes `fleet-collect: …` to stderr at every level. Pass `log` one string: metadata would be printed before the text.
- **What can't be read is null, with its reason in `missing`.** Never guess a value, and never put 0 for one that is not known.
- **A message never repeats what is in a refused file,** nor its full path.
- **A file is written for its owner alone,** beside its final place, and then swapped in whole.

## Changing the file format

Other programs read these files, so version 1 stays as it is. A key that is added, removed or means something else makes a new `hostReadingVersion`. Change the golden files, the README and the rules together.

## Code

- **Lint is part of the check, and one warning fails it.** `oxlint.config.ts` uses `ts-builds/oxlint-functype`. It covers all of the code: never exempt a file or a folder, and never add a disable comment.
- **functype:** use `Option` for a value that may be absent, `Either` for an answer that may be refused, and `Try` around what may throw. Return a `Left`; don't throw.
- **A shape that goes into a file keeps its nulls,** with its type in `Wire<…>`. Code that decides something from a missing value uses `Option`.
- **`type`, not `interface`.** No `any`. All data is `readonly`.
- **Keep reading apart from deciding.** What touches the machine comes in as an argument, such as `HardwareSource`, `DarwinSource` or `GpuSource`, so that a test can give its own.
- **Comments say why, in plain words and short sentences.** So do the README and the messages. Say what a thing does, and use a common word where there is one.

## Tests

- They are in `test/*.spec.ts`, and use Vitest.
- **Every name, size and output in a test is made up,** such as `box-a` or "Acme Press 9000". Never paste what a real machine printed without changing its names.
- Tests write only in a folder from `temp()` in `test/fixture.ts`, and give a command that they start a home folder of its own.
- A test that needs one system says so with `it.runIf`, and passes on the others.
- A new rule for the file gets a golden file: one in `good/`, or one in `refused/` with its reason in `refused.json`.
- Break the code on purpose once, and see the new test fail.

## Versions of the tools

- **Node:** `.nvmrc` holds an exact version, which the publish workflow uses. Pin the patch, never a bare major: npm comes with Node, and some versions of npm can't publish without a token. `engines` is the oldest that users may have.
- **pnpm:** the exact version is in `packageManager`. Change it with `pnpm self-update <version>`, run `pnpm install`, and commit `package.json` and `pnpm-lock.yaml` together.
- **`pnpm/action-setup` is pinned exactly.** Give it no `version:`, because it reads `packageManager`.
- **pnpm's settings** are in `pnpm-workspace.yaml`. An unknown key there fails the install.

## Publishing

CI publishes when a version tag is pushed. Do it only when the owner asks for a release.

```bash
npm version patch   # or minor. It changes package.json, commits, and makes the tag
git push --follow-tags
```

`publish.yml` runs the check, publishes with npm's trusted publishing and provenance, so no token is kept, and then makes a GitHub release. The version in each reading comes from `package.json`, and the build puts it in.
