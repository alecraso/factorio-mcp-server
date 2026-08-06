import { test } from "node:test";
import assert from "node:assert/strict";
import { parseChangelog } from "./parse.js";

// Mirrors the real format confirmed via a live fetch of wube/factorio-data's
// changelog.txt (see #29) — separator lines, Version/Date headers, category
// headers whose names vary release to release, "    - " bullets with an
// optional "[tag]" prefix and/or trailing forum link, and multi-line
// continuations with no "- " prefix that fold back onto the prior bullet.
const FIXTURE = `---------------------------------------------------------------------------------------------------
Version: 2.0.7
Date: 21. 05. 2025
  Modding:
    - Added procession and procession-layer-inheritance-group prototypes.
    - [space-age] Added support for platform transfers at non-planet space locations (e.g solar system edge). (https://forums.factorio.com/134216)
  Bugfixes:
    - Fixed a crash when a script would modify unit group or group commands during the on_build_base_arrived event, which was actually
       a much longer explanation that wraps onto a second line in the source file.
---------------------------------------------------------------------------------------------------
Version: 2.0.6
Date: 14. 05. 2025
  Changes:
    - Reduced early game max enemy expansion group size from 20 to 10.
`;

test("parses version/date/category and attaches them to every entry in that block", () => {
  const entries = parseChangelog(FIXTURE);
  const modding = entries.filter((e) => e.category === "Modding");
  assert.equal(modding.length, 2);
  for (const entry of modding) {
    assert.equal(entry.version, "2.0.7");
    assert.equal(entry.date, "21. 05. 2025");
  }
});

test("extracts a bracketed tag prefix and strips it from the entry text", () => {
  const entries = parseChangelog(FIXTURE);
  const tagged = entries.find((e) => e.text.includes("platform transfers"));
  assert.equal(tagged?.tag, "space-age");
  assert.equal(tagged?.text.startsWith("["), false);
});

test("extracts a trailing forum link and strips it from the entry text", () => {
  const entries = parseChangelog(FIXTURE);
  const linked = entries.find((e) => e.text.includes("platform transfers"));
  assert.equal(linked?.forumLink, "https://forums.factorio.com/134216");
  assert.equal(linked?.text.includes("forums.factorio.com"), false);
});

test("entries with neither tag nor forum link have both fields null", () => {
  const entries = parseChangelog(FIXTURE);
  const plain = entries.find((e) => e.text.startsWith("Added procession"));
  assert.equal(plain?.tag, null);
  assert.equal(plain?.forumLink, null);
});

test("folds a wrapped continuation line back onto the preceding bullet instead of dropping it or starting a new entry", () => {
  const entries = parseChangelog(FIXTURE);
  const bugfix = entries.find((e) => e.category === "Bugfixes");
  assert.ok(bugfix?.text.includes("on_build_base_arrived event, which was actually a much longer explanation"));
  const bugfixCount = entries.filter((e) => e.category === "Bugfixes").length;
  assert.equal(bugfixCount, 1);
});

test("moves to the next version block correctly, resetting category", () => {
  const entries = parseChangelog(FIXTURE);
  const older = entries.find((e) => e.version === "2.0.6");
  assert.equal(older?.category, "Changes");
  assert.equal(older?.date, "14. 05. 2025");
});

test("returns an empty array for empty input", () => {
  assert.deepEqual(parseChangelog(""), []);
});
