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

// Steam on Linux commonly lives under either of these two roots depending on
// distro/install method (native package vs. Steam's own installer script).
function linuxCandidates(): { path: string; isDemo: boolean }[] {
  const home = homedir();
  return [
    { path: join(home, ".steam/steam/steamapps/common/Factorio/bin/x64/factorio"), isDemo: false },
    { path: join(home, ".local/share/Steam/steamapps/common/Factorio/bin/x64/factorio"), isDemo: false },
    // Wube's own tarball download extracts to a user-chosen directory; this
    // is the documented/most common convention, not a guarantee.
    { path: join(home, "factorio/bin/x64/factorio"), isDemo: false },
  ];
}

// Using the ProgramFiles(x86)/ProgramFiles env vars rather than hardcoded
// "C:\Program Files" paths — correct even if Windows is installed to a
// non-default drive/locale.
function windowsCandidates(): { path: string; isDemo: boolean }[] {
  const candidates: { path: string; isDemo: boolean }[] = [];
  const programFilesX86 = process.env["ProgramFiles(x86)"];
  const programFiles = process.env.ProgramFiles;
  if (programFilesX86) {
    candidates.push({
      path: join(programFilesX86, "Steam/steamapps/common/Factorio/bin/x64/factorio.exe"),
      isDemo: false,
    });
  }
  if (programFiles) {
    candidates.push({ path: join(programFiles, "Factorio/bin/x64/factorio.exe"), isDemo: false });
  }
  return candidates;
}

// Only macOS has been verified against a real install; Linux/Windows paths
// above are the documented/conventional locations but are otherwise
// unverified — see #16.
function candidatesForPlatform(): { path: string; isDemo: boolean }[] {
  if (process.platform === "darwin") return macOsCandidates();
  if (process.platform === "linux") return linuxCandidates();
  if (process.platform === "win32") return windowsCandidates();
  return [];
}

/**
 * Default per-platform Factorio mods directory, for reading the user's
 * enabled-mods list (see mods.ts). Returns undefined for a platform with no
 * known convention (or a Windows host missing the expected APPDATA env var)
 * — callers should treat that as "can't detect mods here", not silently
 * assume no mods are enabled.
 */
export function defaultModDirectory(): string | undefined {
  switch (process.platform) {
    case "darwin":
      return join(homedir(), "Library", "Application Support", "factorio", "mods");
    case "linux":
      return join(homedir(), ".factorio", "mods");
    case "win32": {
      const appData = process.env.APPDATA;
      return appData ? join(appData, "Factorio", "mods") : undefined;
    }
    default:
      return undefined;
  }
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
