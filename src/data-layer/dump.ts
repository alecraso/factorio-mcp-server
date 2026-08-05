import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FactorioInstall } from "./install.js";
import type { DataRaw, LocaleData, ModRef } from "./types.js";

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

async function withIsolatedWriteData<T>(
  install: FactorioInstall,
  options: DumpOptions,
  extraArgs: string[],
  timeoutMs: number,
  readResult: (writeDataDir: string, stdout: string) => Promise<T>,
): Promise<T> {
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
    args.push(...extraArgs);

    const { stdout } = await runFactorio(install.binaryPath, args, timeoutMs);
    return await readResult(writeDataDir, stdout);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
}

function parseVersionAndMods(stdout: string): { factorioVersion: string; mods: ModRef[] } {
  const versionMatch = VERSION_LINE.exec(stdout);
  if (!versionMatch) {
    throw new Error("Could not determine Factorio version from dump output.");
  }
  const mods: ModRef[] = [];
  for (const match of stdout.matchAll(MOD_LOAD_LINE)) {
    if (match[1] === "core") continue;
    mods.push({ name: match[1], version: match[2] });
  }
  return { factorioVersion: versionMatch[1], mods };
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
  return withIsolatedWriteData(install, options, ["--dump-data"], timeoutMs, async (writeDataDir, stdout) => {
    const { factorioVersion, mods } = parseVersionAndMods(stdout);
    const dumpPath = join(writeDataDir, "script-output", "data-raw-dump.json");
    const raw = await readFile(dumpPath, "utf8");
    const dataRaw = JSON.parse(raw) as DataRaw;
    return { dataRaw, factorioVersion, mods };
  });
}

/**
 * Runs `factorio --dump-prototype-locale` — a separate invocation from
 * --dump-data (confirmed: combining both flags in one run only produces the
 * data.raw dump, not the locale files), since display names/descriptions
 * live in mod locale files rather than data.raw itself. Writes one
 * `<type>-locale.json` per prototype type to script-output; this merges all
 * of them into a single map keyed by that type name.
 */
export async function dumpPrototypeLocale(
  install: FactorioInstall,
  options: DumpOptions = {},
): Promise<LocaleData> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  return withIsolatedWriteData(
    install,
    options,
    ["--dump-prototype-locale"],
    timeoutMs,
    async (writeDataDir) => {
      const outputDir = join(writeDataDir, "script-output");
      const files = (await readdir(outputDir)).filter((f) => f.endsWith("-locale.json"));

      const locale: LocaleData = {};
      await Promise.all(
        files.map(async (file) => {
          const type = file.replace(/-locale\.json$/, "");
          const raw = await readFile(join(outputDir, file), "utf8");
          locale[type] = JSON.parse(raw) as LocaleData[string];
        }),
      );
      return locale;
    },
  );
}
