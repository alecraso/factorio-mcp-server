import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { detectFactorioInstall, defaultModDirectory } from "./install.js";

// These exercise the real detection logic against whatever this machine
// actually has installed, rather than mocking the filesystem — per design,
// a fabricated "install exists here" fixture wouldn't tell us anything a
// mock didn't already assume. On a machine/CI runner with no Factorio
// install, detection should come back null rather than throwing.

let originalOverride: string | undefined;

beforeEach(() => {
  originalOverride = process.env.FACTORIO_BINARY_PATH;
  delete process.env.FACTORIO_BINARY_PATH;
});

afterEach(() => {
  if (originalOverride === undefined) delete process.env.FACTORIO_BINARY_PATH;
  else process.env.FACTORIO_BINARY_PATH = originalOverride;
});

test("returns null or a real, existing binary path — never a dangling reference", () => {
  const install = detectFactorioInstall();
  if (install === null) return;
  assert.equal(existsSync(install.binaryPath), true);
});

test("FACTORIO_BINARY_PATH override is honored when the file exists", () => {
  // Any real file will do — detectFactorioInstall only checks existence here.
  const thisFile = fileURLToPath(import.meta.url);
  process.env.FACTORIO_BINARY_PATH = thisFile;

  const install = detectFactorioInstall();

  assert.deepEqual(install, { binaryPath: thisFile, isDemo: false });
});

test("FACTORIO_BINARY_PATH override throws clearly when the file doesn't exist", () => {
  process.env.FACTORIO_BINARY_PATH = "/definitely/not/a/real/path/factorio";
  assert.throws(() => detectFactorioInstall(), /FACTORIO_BINARY_PATH/);
});

// defaultModDirectory() branches on process.platform / APPDATA rather than
// anything filesystem-backed, so — unlike detectFactorioInstall() above —
// mocking these is the actual real logic under test, not a fabricated
// filesystem fixture standing in for one.
function withPlatform<T>(platform: NodeJS.Platform, fn: () => T): T {
  const original = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: platform, configurable: true });
  try {
    return fn();
  } finally {
    Object.defineProperty(process, "platform", original);
  }
}

test("defaultModDirectory resolves the macOS Application Support path", () => {
  const dir = withPlatform("darwin", () => defaultModDirectory());
  assert.equal(dir?.endsWith("Library/Application Support/factorio/mods"), true);
});

test("defaultModDirectory resolves the Linux ~/.factorio/mods path", () => {
  const dir = withPlatform("linux", () => defaultModDirectory());
  assert.equal(dir?.endsWith(".factorio/mods"), true);
});

test("defaultModDirectory resolves %APPDATA%/Factorio/mods on Windows when APPDATA is set", () => {
  const originalAppData = process.env.APPDATA;
  process.env.APPDATA = "C:\\Users\\tester\\AppData\\Roaming";
  try {
    const dir = withPlatform("win32", () => defaultModDirectory());
    // join() follows the actual runtime OS's separator, not the mocked
    // process.platform — build the expectation the same way defaultModDirectory
    // does internally so this assertion is portable across the OS running the tests.
    assert.equal(dir, join(process.env.APPDATA, "Factorio", "mods"));
  } finally {
    if (originalAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = originalAppData;
  }
});

test("defaultModDirectory returns undefined on Windows when APPDATA is missing", () => {
  const originalAppData = process.env.APPDATA;
  delete process.env.APPDATA;
  try {
    const dir = withPlatform("win32", () => defaultModDirectory());
    assert.equal(dir, undefined);
  } finally {
    if (originalAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = originalAppData;
  }
});

test("defaultModDirectory returns undefined for an unrecognized platform", () => {
  const dir = withPlatform("freebsd", () => defaultModDirectory());
  assert.equal(dir, undefined);
});

test("detectFactorioInstall doesn't throw when probing Linux candidate paths (even without a real Linux install here)", () => {
  const install = withPlatform("linux", () => detectFactorioInstall());
  if (install === null) return;
  assert.equal(existsSync(install.binaryPath), true);
});

test("detectFactorioInstall doesn't throw when probing Windows candidate paths (even without a real Windows install here)", () => {
  const install = withPlatform("win32", () => detectFactorioInstall());
  if (install === null) return;
  assert.equal(existsSync(install.binaryPath), true);
});
