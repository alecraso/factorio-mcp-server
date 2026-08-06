# Vendored static data snapshot

`data-raw-dump.json` and `meta.json` in this directory are a generated,
vanilla + Space Age (owned expansions) `data.raw` snapshot, produced by
`npm run update-static-snapshot` from a legitimately-owned local Factorio
install via `factorio --dump-data`. No mods, art assets, sounds, or original
Lua source are included — just the derived JSON prototype/recipe data.

This mirrors the precedent set by Wube's own [`wube/factorio-data`](https://github.com/wube/factorio-data)
(raw prototype definitions published "to help mod authors") and the
[`data-raw-prototypes`](https://mods.factorio.com/mod/data-raw-prototypes)
mod on the official mod portal, which exports/redistributes the same kind of
derived data. See [issue #14](https://github.com/alecraso/factorio-mcp-server/issues/14)
for the full research and decision to proceed on this basis.

`meta.json`'s `pinnedTag` matches the corresponding tag in `wube/factorio-data`
(both use the exact Factorio version string), so the source Lua for this
snapshot's version can always be cross-referenced there.

**Known limitation:** this snapshot does not include locale data (display
names/descriptions come from mod locale files, not `data.raw`, and would
require a separate large vendored file). Static-mode responses always have
`displayName: null`; only a live local install resolves display text.

**Regenerating:** run `npm run update-static-snapshot` with a full (non-demo)
Factorio install available and no mods enabled — the script refuses to run
against a demo build or an install with non-builtin mods active, and refuses
to write a snapshot representing anything other than vanilla + owned
expansions.
