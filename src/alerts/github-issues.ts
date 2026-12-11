/**
 * Turns check results into GitHub issues (#25): one open issue per failing
 * check, assigned to the person who should hear about it, so the alert
 * reaches them through GitHub's own notifications (email / mobile push) with
 * no extra account or secret. A recovered check gets a comment and its issue
 * closed. Anything that can produce a `CheckResult` (uptime probes here, a
 * saves-volume check later — #13) can reuse `syncAlertIssues`.
 */

export interface CheckResult {
  /** Stable id: the issue for this check is found by it, so never rename one casually. */
  key: string;
  /** Human-readable name, used in the issue title. */
  name: string;
  ok: boolean;
  /** What was observed — the issue body / recovery comment. */
  detail: string;
  /** Issue title prefix when it fails; "Down" unless the check isn't about an outage (e.g. "Nearly full"). */
  headline?: string;
}

export interface AlertIssueOptions {
  /** `owner/name`. */
  repo: string;
  token: string;
  /** GitHub login to assign new alert issues to (assignment guarantees a notification). */
  assignee?: string;
  label?: string;
  apiBase?: string;
  fetchImpl?: typeof fetch;
  log?: (line: string) => void;
}

export type AlertAction =
  | { kind: "opened"; key: string; issue: number }
  | { kind: "still-open"; key: string; issue: number }
  | { kind: "closed"; key: string; issue: number }
  | { kind: "ok"; key: string };

export const DEFAULT_ALERT_LABEL = "uptime-alert";

const markerFor = (key: string): string => `<!-- alert-key: ${key} -->`;

export function alertKeyOf(body: string | null | undefined): string | null {
  const match = /<!-- alert-key: ([^ ]+) -->/.exec(body ?? "");
  return match ? match[1] : null;
}

interface IssueSummary {
  number: number;
  body: string | null;
  pull_request?: unknown;
}

export async function syncAlertIssues(results: CheckResult[], options: AlertIssueOptions): Promise<AlertAction[]> {
  const label = options.label ?? DEFAULT_ALERT_LABEL;
  const apiBase = options.apiBase ?? "https://api.github.com";
  const doFetch = options.fetchImpl ?? fetch;
  const log = options.log ?? (() => {});

  async function gh<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await doFetch(`${apiBase}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${options.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`GitHub ${method} ${path} → ${res.status}: ${await res.text()}`);
    return (await res.json()) as T;
  }

  const open = await gh<IssueSummary[]>(
    "GET",
    `/repos/${options.repo}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=100`,
  );
  const openByKey = new Map<string, number>();
  for (const issue of open) {
    if (issue.pull_request) continue;
    const key = alertKeyOf(issue.body);
    if (key && !openByKey.has(key)) openByKey.set(key, issue.number);
  }

  const actions: AlertAction[] = [];
  for (const result of results) {
    const existing = openByKey.get(result.key);
    if (!result.ok && existing === undefined) {
      const created = await gh<{ number: number }>("POST", `/repos/${options.repo}/issues`, {
        title: `🚨 ${result.headline ?? "Down"}: ${result.name}`,
        body: `${markerFor(result.key)}\n**${result.name}** failed its check.\n\n${result.detail}\n\nThis issue closes itself when the check passes again.`,
        labels: [label],
        ...(options.assignee ? { assignees: [options.assignee] } : {}),
      });
      log(`opened #${created.number} for ${result.key}`);
      actions.push({ kind: "opened", key: result.key, issue: created.number });
    } else if (!result.ok && existing !== undefined) {
      // Already alerted; stay quiet rather than notify on every run.
      actions.push({ kind: "still-open", key: result.key, issue: existing });
    } else if (result.ok && existing !== undefined) {
      await gh("POST", `/repos/${options.repo}/issues/${existing}/comments`, {
        body: `✅ Recovered: ${result.detail}`,
      });
      await gh("PATCH", `/repos/${options.repo}/issues/${existing}`, { state: "closed", state_reason: "completed" });
      log(`closed #${existing} for ${result.key}`);
      actions.push({ kind: "closed", key: result.key, issue: existing });
    } else {
      actions.push({ kind: "ok", key: result.key });
    }
  }
  return actions;
}
