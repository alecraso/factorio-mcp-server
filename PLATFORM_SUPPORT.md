# Local-install platform support

Honest status of local Factorio auto-detection (`src/data-layer/install.ts`,
`src/data-layer/mods.ts`) as of #16. This only matters for running the
server against your own local install (stdio mode, or self-hosting with
`FACTORIO_BINARY_PATH`) — the hosted connector always uses the vendored
static snapshot (#15) regardless of platform.

| Platform | Binary detection                          | Mod directory detection                | Verified against a real install? |
| -------- | ------------------------------------------ | ---------------------------------------- | --------------------------------- |
| macOS    | Steam + `/Applications/factorio.app`        | `~/Library/Application Support/factorio/mods` | Yes                                |
| Linux    | Steam (both common install roots) + `~/factorio` | `~/.factorio/mods`                        | No — conventional paths, untested  |
| Windows  | Steam + standalone, via `%ProgramFiles(x86)%`/`%ProgramFiles%` | `%APPDATA%\Factorio\mods`                | No — conventional paths, untested  |

## Escape hatch (all platforms)

If auto-detection doesn't find your install — including on Linux/Windows,
where the paths above are best-effort and unverified — set
`FACTORIO_BINARY_PATH` to your Factorio binary directly:

```bash
export FACTORIO_BINARY_PATH=/path/to/your/factorio
```

This always takes priority over auto-detection and is the reliable option
until the Linux/Windows candidate paths above get real-world verification.

## What happens when mod-directory detection fails

If a Factorio binary is found but the mod directory can't be determined
(unrecognized platform, or `APPDATA` missing on Windows), the server logs a
clear warning to stderr and dumps vanilla + expansion data only — any
third-party mods you have enabled won't be reflected, but you'll see why
rather than silently getting incomplete data.
