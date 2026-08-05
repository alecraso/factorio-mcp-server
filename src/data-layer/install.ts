import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface FactorioInstall {
  binaryPath: string;
  /** True for the free demo build, which lacks Space Age / paid DLC prototype data. */
  isDemo: boolean;
}

function macOsCandidates(): { path: string; isDemo: boolean }[] {
  const home = homedir();
  return [
    // Steam builds are full installs; prefer them over the standalone demo.
    {
      path: join(
        home,
        "Library/Application Support/Steam/steamapps/common/Factorio/factorio.app/Contents/MacOS/factorio",
      ),
      isDemo: false,
    },
    { path: "/Applications/factorio.app/Contents/MacOS/factorio", isDemo: false },
  ];
}

// TODO: Linux (Steam ~/.steam/steam/steamapps/common/Factorio/bin/x64/factorio,
// standalone ~/factorio/bin/x64/factorio) and Windows (Steam/standalone Program Files
// paths) candidates are unverified — only macOS has been tested against a real install.
function candidatesForPlatform(): { path: string; isDemo: boolean }[] {
  if (process.platform === "darwin") return macOsCandidates();
  return [];
}

/**
 * Locates a usable Factorio binary. Checks FACTORIO_BINARY_PATH first, then
 * known per-platform install locations. Prefers full (non-demo) installs,
 * since the demo build is missing Space Age / paid DLC prototype data.
 */
export function detectFactorioInstall(): FactorioInstall | null {
  const override = process.env.FACTORIO_BINARY_PATH;
  if (override) {
    if (!existsSync(override)) {
      throw new Error(
        `FACTORIO_BINARY_PATH is set to "${override}" but no file exists there.`,
      );
    }
    return { binaryPath: override, isDemo: false };
  }

  const found = candidatesForPlatform().filter((c) => existsSync(c.path));
  if (found.length === 0) return null;

  const full = found.find((c) => !c.isDemo);
  const chosen = full ?? found[0];
  return { binaryPath: chosen.path, isDemo: chosen.isDemo };
}
