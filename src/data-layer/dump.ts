import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FactorioInstall } from "./install.js";
import type { DataRaw, ModRef } from "./types.js";

export interface DumpResult {
  dataRaw: DataRaw;
  factorioVersion: string;
  mods: ModRef[];
}

export interface DumpOptions {
  /** Real user mod directory to load enabled mods from (read-only). Omit to dump vanilla+expansion only. */
  modDirectory?: string;
  timeoutMs?: number;
}

function runFactorio(
  binaryPath: string,
  args: string[],
  timeoutMs: number,
): Promise<{ stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(binaryPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`factorio ${args.join(" ")} timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`factorio ${args.join(" ")} exited with code ${code}: ${stderr || stdout}`));
        return;
      }
      resolve({ stdout });
    });
  });
}

const VERSION_LINE = /Factorio (\d+\.\d+\.\d+)/;
const VERSION_FLAG_LINE = /^Version: (\d+\.\d+\.\d+)/m;
const MOD_LOAD_LINE = /Loading mod (\S+) (\S+) \(data\.lua\)/g;

/**
 * `factorio --version` exits in well under a second (no lock, no data
 * load) — used to cheaply resolve the cache key before deciding whether a
 * full `--dump-data` run (several seconds) is actually needed.
 */
export async function getFactorioVersionQuick(install: FactorioInstall): Promise<string> {
  const { stdout } = await runFactorio(install.binaryPath, ["--version"], 15_000);
  const match = VERSION_FLAG_LINE.exec(stdout);
  if (!match) {
    throw new Error("Could not parse Factorio version from --version output.");
  }
  return match[1];
}

/**
 * Runs `factorio --dump-data` in an isolated write-data directory so it never
 * contends for the user-data lock held by an already-running game session
 * (confirmed necessary: the default write-data dir holds an exclusive
 * `.lock` file while the game is open). Optionally points --mod-directory at
 * the user's real mods folder (read-only, no lock) so the dump reflects
 * their actually-enabled mods rather than vanilla+expansion only.
 */
export async function dumpDataRaw(
  install: FactorioInstall,
  options: DumpOptions = {},
): Promise<DumpResult> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const workDir = await mkdtemp(join(tmpdir(), "factorio-mcp-dump-"));
  const writeDataDir = join(workDir, "write-data");
  const configPath = join(workDir, "config.ini");

  try {
    await mkdir(writeDataDir, { recursive: true });
    await writeFile(
      configPath,
      `[path]\nread-data=__PATH__system-read-data__\nwrite-data=${writeDataDir}\n`,
    );

    const args = ["--config", configPath];
    if (options.modDirectory) args.push("--mod-directory", options.modDirectory);
    args.push("--dump-data");

    const { stdout } = await runFactorio(install.binaryPath, args, timeoutMs);

    const versionMatch = VERSION_LINE.exec(stdout);
    if (!versionMatch) {
      throw new Error("Could not determine Factorio version from --dump-data output.");
    }
    const factorioVersion = versionMatch[1];

    const mods: ModRef[] = [];
    for (const match of stdout.matchAll(MOD_LOAD_LINE)) {
      if (match[1] === "core") continue;
      mods.push({ name: match[1], version: match[2] });
    }

    const dumpPath = join(writeDataDir, "script-output", "data-raw-dump.json");
    const raw = await readFile(dumpPath, "utf8");
    const dataRaw = JSON.parse(raw) as DataRaw;

    return { dataRaw, factorioVersion, mods };
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}
