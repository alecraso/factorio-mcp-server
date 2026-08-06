export interface ChangelogEntry {
  version: string;
  date: string;
  category: string;
  /** Bracketed prefix tag on some entries, e.g. "space-age". Null when absent. */
  tag: string | null;
  text: string;
  /** Trailing forums.factorio.com link some entries carry. Null when absent. */
  forumLink: string | null;
}
