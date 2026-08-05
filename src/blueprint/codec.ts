import { deflateSync, inflateSync } from "node:zlib";

// A Factorio blueprint string is: a single version-byte character (currently
// always "0"), followed by base64-encoded zlib-deflated JSON. This module is
// the single place that knows that — every blueprint source (site adapters,
// a string pasted directly by a user) funnels through here.
const BLUEPRINT_STRING_VERSION = "0";

export function decodeBlueprintString(blueprintString: string): unknown {
  const trimmed = blueprintString.trim();
  if (trimmed.length < 2) {
    throw new Error("Blueprint string is too short to contain a version byte and data.");
  }
  const versionByte = trimmed[0];
  const payload = trimmed.slice(1);

  let json: string;
  try {
    json = inflateSync(Buffer.from(payload, "base64")).toString("utf8");
  } catch (err) {
    throw new Error(
      `Failed to inflate blueprint string (version byte "${versionByte}"): ${(err as Error).message}`,
    );
  }

  try {
    return JSON.parse(json);
  } catch (err) {
    throw new Error(`Blueprint string inflated but did not contain valid JSON: ${(err as Error).message}`);
  }
}

export function encodeBlueprintString(data: unknown): string {
  const json = JSON.stringify(data);
  const compressed = deflateSync(Buffer.from(json, "utf8"));
  return `${BLUEPRINT_STRING_VERSION}${compressed.toString("base64")}`;
}
