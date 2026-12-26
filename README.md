# agent-fleets-collector

Writes one machine's hardware to a small JSON file: its processor, memory, disk and NVIDIA graphics cards, and how busy they are. It also checks such files.

It opens no port, sends nothing and runs no shell. A dashboard, called a **board** below, can then read one file for each machine. Bringing the files to it is up to you, with `rsync` or a synced folder.

## Use

On npm it is `fleet-collector`.

It needs Node 24 or later. Install it with `npm i -g fleet-collector`, and the command is `fleet-collect`. Or run it once with `npx`:

```bash
npx fleet-collector collect --dry-run     # print this machine's reading, and write nothing
npx fleet-collector collect               # write it once
npx fleet-collector collect --watch       # write it every 10 seconds, until stopped
npx fleet-collector validate box-a.json   # say whether a file is good
```

| Option               | What it does                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------- |
| `--out <file>`       | Where to write. Left out, it is `~/.local/state/fleet/hosts/<host>.json`                 |
| `--host <name>`      | The machine's name in the file. Left out, it is its own name, in small letters           |
| `--disk-path <path>` | Measure the filesystem that holds this full path. Left out, it is the one that holds `/` |

- **Give `--host` when the machine's own name ends in `.local` or `.localdomain`,** as a Mac's often does. A warning on stderr says so.
- **`units --systemd` or `units --launchd`** prints a file that keeps it running. See "Keep it running" below.
- **Exit code:** 0 when it went well, 1 when `validate` refuses a file, 2 when something is wrong with the command.
- **The file is for its owner alone** (mode 600), and is swapped in whole, so nobody reads half of one. Keep those rights when you copy it: `rsync -p` does.

## Measure another disk

On a storage box, the system is often on a small partition, and the data on a large pool that is mounted elsewhere. Name the pool, and `disk` is about that:

```bash
npx fleet-collector collect --dry-run --disk-path /volume1
```

- **A pool that is not mounted is never mistaken for the small partition.** `disk` is null while the path is not there, or is on the system's own disk. `missing` then says why.
- **It is asked about anew for each reading,** so with `--watch` a pool that is mounted late shows up by itself.
- **Name a disk of this machine, not a network mount.** One that hangs can hold up every reading.
- **It must be a full path.** `units` takes it too, and puts it in the file that it prints.

## Keep it running

`fleet-collect units` prints a file that runs `collect --watch` when you log in, and starts it again if it fails. It prints, and no more: saving the file and starting it are up to you. Install the package first, because a copy that `npx` fetched can be removed at any time. Do this as yourself, without `sudo`, on the machine that it is for.

Linux, with systemd:

```bash
npm i -g fleet-collector
mkdir -p ~/.config/systemd/user
fleet-collect units --systemd --host box-a > ~/.config/systemd/user/fleet-collect.service
systemctl --user daemon-reload && systemctl --user enable --now fleet-collect.service
loginctl enable-linger   # keep it running while you are logged out
```

macOS, with launchd:

```bash
npm i -g fleet-collector
mkdir -p ~/Library/LaunchAgents
fleet-collect units --launchd --host box-a > ~/Library/LaunchAgents/io.github.sapientsai.agent-fleets-collector.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/io.github.sapientsai.agent-fleets-collector.plist
```

- **`--host`, `--out` and `--disk-path` go into the file.** A path in it can't have a double quote, a backslash or a control character.
- **The file names Node and this program by their full paths.** Make it again after you update or move either.
- **It sets no `PATH`,** because every program that it runs has a full path.
- **On a Mac it runs while you are logged in,** and its warnings go to `~/Library/Logs/agent-fleets-collector.log`. On Linux, read them with `journalctl --user -u fleet-collect.service`.
- **To stop it for good,** run `systemctl --user disable --now fleet-collect.service`, or `launchctl bootout gui/$(id -u)/io.github.sapientsai.agent-fleets-collector`. Then delete the file.

## What it reads

| System | From                                                              | Graphics cards |
| ------ | ----------------------------------------------------------------- | -------------- |
| Linux  | `/proc`, `/sys` and the size of one filesystem                    | `nvidia-smi`   |
| macOS  | `sysctl`, `vm_stat`, `df`, and Node's own count of processor time | Not read       |
| Others | Nothing. Each part is null, with the reason                       | Not read       |

Programs are run by their full paths, never through `PATH`.

- **How busy the processor is takes two counts,** half a second apart, so one reading takes a little longer than that.
- **Memory in use** is what isn't available, so caches that can be given back don't count.
- **On many ARM boards the processor's `model` is the name of the board,** because Linux gives no processor name there.
- **A guest is known by its kernel's name (WSL) or by a processor flag (other virtual machines on x86).** A container, or a virtual machine on ARM Linux, is taken for a physical machine.
- **Tried on** x86 and ARM Linux and a Mac with an Apple processor. Nobody has tried it on a Mac with an Intel processor.

## The file, version 1

```json
{
  "hostReadingVersion": 1,
  "host": "box-a",
  "at": 1798000000000,
  "collector": { "name": "agent-fleets-collector", "version": "0.1.0", "platform": "linux" },
  "guest": false,
  "cpu": {
    "threads": 16,
    "cores": 8,
    "model": "Acme Press 9000",
    "clockMhz": 4200,
    "clockBasis": "max",
    "busyPercent": 12.5,
    "busyAt": 1798000000000
  },
  "ram": { "usedBytes": 6000000000, "totalBytes": 16000000000 },
  "disk": { "usedBytes": 0, "totalBytes": 500000000000 },
  "gpu": {
    "devices": [
      { "name": "Acme Loom 70", "memoryTotalBytes": 17179869184, "memoryUsedBytes": 4294967296, "busyPercent": null }
    ]
  },
  "missing": { "gpu.0.busyPercent": "the driver doesn't give it" }
}
```

- **Every key must be there, and no other.** `guest`, `cpu`, `ram`, `disk`, `gpu`, all in `cpu` but `threads`, and all in a card may be null. Each null has its reason in `missing`, such as `"cpu.model"`.
- **`disk` is one filesystem:** the one that holds `/`, unless the machine's owner named another with `--disk-path`. The reading does not say which.
- **Times** are milliseconds since 1970, UTC. `at` may be at most 5 minutes ahead of the reader's clock.
- **`clockBasis`** is `max` for the top speed, and `reported` for what the system says of it, which can be the speed just then.
- **A text** has 1 to 128 characters and no slash. A reason may have 200.
- **A file is taken whole or refused whole.** It must be a regular file named `<host>.json`, of at most 64 KB, that belongs to the reader and that nobody else has rights to.

**Any program may write or read one.** The golden files say what is taken and what is refused, and they come with the package, in `test/fixtures/host-reading/`.

## From code

```ts
import { readFileSync } from "node:fs"

import { hostReadingIn } from "fleet-collector"

const reading = hostReadingIn(JSON.parse(readFileSync("box-a.json", "utf8")), "box-a", Date.now())
reading.fold(
  (why) => console.error(why.message),
  (r) => console.log(r.cpu?.threads),
)
```

It gives an `Either` from [functype](https://github.com/jordanburke/functype). `readReadingFile` opens a file with the checks on its size and rights.

## License

MIT
