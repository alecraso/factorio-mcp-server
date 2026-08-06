import type { ChangelogEntry } from "./types.js";

const SEPARATOR_LINE = /^-{10,}$/;
const VERSION_LINE = /^Version:\s*(.+)$/;
const DATE_LINE = /^Date:\s*(.+)$/;
// 2-space-indented, no leading "- " — distinguishes a category header
// ("  Modding:") from a 4-space-indented bullet ("    - Added ...").
const CATEGORY_LINE = /^ {2}([A-Za-z][A-Za-z ]*):\s*$/;
const BULLET_LINE = /^ {4}- (.*)$/;
const TAG_PREFIX = /^\[([\w-]+)\]\s*/;
const FORUM_LINK_SUFFIX = /\s*\((https:\/\/forums\.factorio\.com\/\S+)\)\s*$/;

/**
 * Parses Wube's changelog.txt format (confirmed against a live fetch of
 * https://raw.githubusercontent.com/wube/factorio-data/master/changelog.txt
 * — see #29). Each version block is separated by a `---...` line, starts
 * with `Version:`/`Date:`, then category headers ("  Modding:", "  Bugfixes:",
 * etc. — the set varies release to release, not a fixed enum) each holding
 * `    - ` bullet entries. Some entries wrap onto further-indented
 * continuation lines with no "- " prefix (confirmed present as far back as
 * the file goes) — those are folded back onto the preceding bullet's text
 * rather than becoming their own (headerless) entries.
 */
export function parseChangelog(text: string): ChangelogEntry[] {
  const entries: ChangelogEntry[] = [];
  let version = "";
  let date = "";
  let category = "";
  let lastEntry: ChangelogEntry | null = null;

  for (const rawLine of text.split("\n")) {
    const line = rawLine.replace(/\r$/, "");

    if (SEPARATOR_LINE.test(line)) {
      category = "";
      lastEntry = null;
      continue;
    }

    const versionMatch = VERSION_LINE.exec(line);
    if (versionMatch) {
      version = versionMatch[1].trim();
      category = "";
      lastEntry = null;
      continue;
    }

    const dateMatch = DATE_LINE.exec(line);
    if (dateMatch) {
      date = dateMatch[1].trim();
      continue;
    }

    const categoryMatch = CATEGORY_LINE.exec(line);
    if (categoryMatch) {
      category = categoryMatch[1].trim();
      lastEntry = null;
      continue;
    }

    const bulletMatch = BULLET_LINE.exec(line);
    if (bulletMatch) {
      let body = bulletMatch[1].trim();
      let tag: string | null = null;
      const tagMatch = TAG_PREFIX.exec(body);
      if (tagMatch) {
        tag = tagMatch[1];
        body = body.slice(tagMatch[0].length);
      }
      let forumLink: string | null = null;
      const linkMatch = FORUM_LINK_SUFFIX.exec(body);
      if (linkMatch) {
        forumLink = linkMatch[1];
        body = body.slice(0, linkMatch.index).trimEnd();
      }
      const entry: ChangelogEntry = { version, date, category, tag, text: body, forumLink };
      entries.push(entry);
      lastEntry = entry;
      continue;
    }

    const trimmed = line.trim();
    if (trimmed && lastEntry && category) {
      lastEntry.text = `${lastEntry.text} ${trimmed}`.trim();
      if (!lastEntry.forumLink) {
        const linkMatch = FORUM_LINK_SUFFIX.exec(lastEntry.text);
        if (linkMatch) {
          lastEntry.forumLink = linkMatch[1];
          lastEntry.text = lastEntry.text.slice(0, linkMatch.index).trimEnd();
        }
      }
    }
  }

  return entries;
}
