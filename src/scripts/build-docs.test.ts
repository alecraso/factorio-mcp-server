import { test } from "node:test";
import assert from "node:assert/strict";
import { rewriteRelativeLinks, wrapTablesForScroll } from "./build-docs.js";

test("rewriteRelativeLinks rewrites a relative repo-file link to a GitHub blob URL", () => {
  const result = rewriteRelativeLinks("see [DEPLOY.md](DEPLOY.md) for the runbook", "https://github.com/x/y/blob/main/");
  assert.equal(result, "see [DEPLOY.md](https://github.com/x/y/blob/main/DEPLOY.md) for the runbook");
});

test("rewriteRelativeLinks rewrites a relative link into a subdirectory", () => {
  const result = rewriteRelativeLinks("see [static/README.md](static/README.md)", "https://github.com/x/y/blob/main/");
  assert.equal(result, "see [static/README.md](https://github.com/x/y/blob/main/static/README.md)");
});

test("rewriteRelativeLinks leaves a same-page anchor link alone", () => {
  const result = rewriteRelativeLinks("see [Data accuracy](#data-accuracy-static-vs-live) below", "https://github.com/x/y/blob/main/");
  assert.equal(result, "see [Data accuracy](#data-accuracy-static-vs-live) below");
});

test("rewriteRelativeLinks leaves an already-absolute link alone", () => {
  const result = rewriteRelativeLinks("see [factorio.com](https://factorio.com) for more", "https://github.com/x/y/blob/main/");
  assert.equal(result, "see [factorio.com](https://factorio.com) for more");
});

test("rewriteRelativeLinks leaves a mailto: link alone", () => {
  const result = rewriteRelativeLinks("contact [me](mailto:me@example.com)", "https://github.com/x/y/blob/main/");
  assert.equal(result, "contact [me](mailto:me@example.com)");
});

test("wrapTablesForScroll wraps a rendered table in a scroll container", () => {
  const html = "<p>intro</p><table><thead><tr><th>a</th></tr></thead></table><p>outro</p>";
  const result = wrapTablesForScroll(html);
  assert.equal(result, '<p>intro</p><div class="table-scroll"><table><thead><tr><th>a</th></tr></thead></table></div><p>outro</p>');
});

test("wrapTablesForScroll is a no-op when there's no table", () => {
  const html = "<p>no tables here</p>";
  assert.equal(wrapTablesForScroll(html), html);
});
