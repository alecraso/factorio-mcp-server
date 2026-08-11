import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { marked } from "marked";
import { gfmHeadingId } from "marked-gfm-heading-id";

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const README_PATH = join(ROOT_DIR, "README.md");
const OUT_PATH = join(ROOT_DIR, "dist", "docs.html");

const REPO_BLOB_BASE = "https://github.com/alecraso/factorio-mcp-server/blob/main/";

/**
 * README links to sibling repo files (DEPLOY.md, PLATFORM_SUPPORT.md, ...)
 * by relative path, which only resolves on GitHub itself — this page has no
 * route serving those files locally, so point them at the GitHub blob view
 * instead. Same-page anchors (#...) and already-absolute links are left
 * alone.
 */
export function rewriteRelativeLinks(markdown: string, blobBaseUrl: string = REPO_BLOB_BASE): string {
  return markdown.replace(/]\(([^)]+)\)/g, (match, href: string) => {
    if (href.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(href)) return match;
    return `](${blobBaseUrl}${href})`;
  });
}

/**
 * marked's default table output isn't scrollable on its own — without this,
 * a wide table (like the tool list) blows out the page width on narrow
 * viewports instead of scrolling within its own container. Matches the
 * `.table-scroll` treatment already used in static/homepage.html and
 * static/site.css.
 */
export function wrapTablesForScroll(html: string): string {
  return html.replace(/<table>/g, '<div class="table-scroll"><table>').replace(/<\/table>/g, "</table></div>");
}

function renderPage(bodyHtml: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>factorio-mcp-server docs</title>
<meta name="description" content="Full setup and usage docs for factorio-mcp-server, generated from the project README." />
<link rel="stylesheet" href="/site.css" />
</head>
<body>
<p><a href="/">&larr; factorio-mcp-server</a></p>
<section class="card">
${bodyHtml}
</section>
<footer>
  <a href="https://github.com/alecraso/factorio-mcp-server">Source on GitHub</a>
  &middot; <a href="/llms.txt">llms.txt</a>
</footer>
</body>
</html>
`;
}

async function main(): Promise<void> {
  const readme = readFileSync(README_PATH, "utf8");
  marked.use(gfmHeadingId());
  const bodyHtml = wrapTablesForScroll(await marked.parse(rewriteRelativeLinks(readme)));
  writeFileSync(OUT_PATH, renderPage(bodyHtml), "utf8");
  console.error(`Wrote ${OUT_PATH}`);
}

await main();
