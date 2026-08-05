export interface ModRef {
  name: string;
  version: string;
}

export interface DataSourceInfo {
  kind: "live" | "static";
  /** Factorio version the data reflects, e.g. "2.1.12". */
  factorioVersion: string;
  /** Enabled mods (beyond base/space-age/quality/elevated-rails/recycler), in load order. */
  mods: ModRef[];
  /** Set when kind is "static": the factorio-data / dump tag this snapshot is pinned to. */
  pinnedTag?: string;
  dumpedAt: string;
}

/** Mirrors data.raw: prototype type -> prototype name -> prototype fields. */
export type DataRaw = Record<string, Record<string, unknown>>;

export interface DataRawResult {
  source: DataSourceInfo;
  dataRaw: DataRaw;
}
