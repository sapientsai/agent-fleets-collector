# Changelog

## Not released yet

- **Changed:** the build puts the version in. Before, `package.json` was read when the program started, so a program that this package was built into told its own version, or could not start.

## 0.2.0, 2026-12-26

- **Added:** `--disk-path <path>`, for `collect` and `units`, measures the filesystem that holds that path. Left out, it is the one that holds `/`, as before. From code, it is the second argument of `readerFor`, `hardwareReader` and `darwinReader`.
- **Changed:** `HardwareSource.root` is given the path to ask about, and says in `isOnRoot` whether that is on the same device as `/`. `DarwinSource` has an `isOnRoot` too. A source without it still works for `/`. For any other path, add it, or `disk` is null.

## 0.1.0, 2026-12-25

- `fleet-collect collect` writes this machine's hardware to a file, and `fleet-collect validate` checks one.
- `fleet-collect units --systemd | --launchd` prints a file that keeps `collect --watch` running. It installs and starts nothing.
