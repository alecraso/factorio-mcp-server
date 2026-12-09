import { test } from "node:test";
import assert from "node:assert/strict";
import { alertKeyOf, syncAlertIssues, type CheckResult } from "./github-issues.js";

interface Call {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
}

function fakeGitHub(openIssues: { number: number; body: string; pull_request?: unknown }[]) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const path = url.replace("https://api.github.com", "");
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ method: init.method ?? "GET", path, body });
    if (init.method === "GET") return new Response(JSON.stringify(openIssues), { status: 200 });
    if (init.method === "POST" && path.endsWith("/issues")) return new Response(JSON.stringify({ number: 99 }), { status: 201 });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const down: CheckResult = { key: "mcp-health", name: "MCP /health", ok: false, detail: "returned 502" };
const up: CheckResult = { key: "mcp-health", name: "MCP /health", ok: true, detail: "returned 200" };

test("alertKeyOf reads the hidden marker, or null without one", () => {
  assert.equal(alertKeyOf("<!-- alert-key: companion -->\nbody"), "companion");
  assert.equal(alertKeyOf("no marker"), null);
  assert.equal(alertKeyOf(null), null);
});

test("a new failure opens a labelled, assigned issue carrying its key", async () => {
  const gh = fakeGitHub([]);
  const actions = await syncAlertIssues([down], { repo: "o/r", token: "t", assignee: "o", fetchImpl: gh.fetchImpl });
  assert.deepEqual(actions, [{ kind: "opened", key: "mcp-health", issue: 99 }]);
  const create = gh.calls.find((c) => c.method === "POST");
  assert.equal(create?.path, "/repos/o/r/issues");
  assert.deepEqual(create?.body?.labels, ["uptime-alert"]);
  assert.deepEqual(create?.body?.assignees, ["o"]);
  assert.equal(alertKeyOf(String(create?.body?.body)), "mcp-health");
  assert.match(String(create?.body?.title), /Down: MCP \/health/);
});

test("a failure that already has an open issue doesn't open or comment again", async () => {
  const gh = fakeGitHub([{ number: 7, body: "<!-- alert-key: mcp-health -->" }]);
  const actions = await syncAlertIssues([down], { repo: "o/r", token: "t", fetchImpl: gh.fetchImpl });
  assert.deepEqual(actions, [{ kind: "still-open", key: "mcp-health", issue: 7 }]);
  assert.equal(gh.calls.filter((c) => c.method !== "GET").length, 0);
});

test("a recovery comments on and closes the open issue", async () => {
  const gh = fakeGitHub([{ number: 7, body: "<!-- alert-key: mcp-health -->" }]);
  const actions = await syncAlertIssues([up], { repo: "o/r", token: "t", fetchImpl: gh.fetchImpl });
  assert.deepEqual(actions, [{ kind: "closed", key: "mcp-health", issue: 7 }]);
  assert.deepEqual(
    gh.calls.filter((c) => c.method !== "GET").map((c) => `${c.method} ${c.path}`),
    ["POST /repos/o/r/issues/7/comments", "PATCH /repos/o/r/issues/7"],
  );
});

test("open issues for other keys, and pull requests, are left alone", async () => {
  const gh = fakeGitHub([
    { number: 3, body: "<!-- alert-key: companion -->" },
    { number: 4, body: "<!-- alert-key: mcp-health -->", pull_request: {} },
  ]);
  const actions = await syncAlertIssues([up], { repo: "o/r", token: "t", fetchImpl: gh.fetchImpl });
  assert.deepEqual(actions, [{ kind: "ok", key: "mcp-health" }]);
  assert.equal(gh.calls.length, 1);
});

test("a GitHub API error is thrown, so the workflow run fails visibly", async () => {
  const fetchImpl = (async () => new Response("bad credentials", { status: 401 })) as unknown as typeof fetch;
  await assert.rejects(syncAlertIssues([down], { repo: "o/r", token: "t", fetchImpl }), /401/);
});
