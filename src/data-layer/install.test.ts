import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { detectFactorioInstall } from "./install.js";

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
