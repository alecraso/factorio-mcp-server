export interface FetchedBlueprint {
  blueprintString: string;
  site: string;
}

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Fetching ${url} failed: ${res.status} ${res.statusText}`);
  }
  return res.text();
}

function hostnameOf(url: string): string {
  return new URL(url).hostname.replace(/^www\./, "");
}

// Firebase project backing factorioprints.com — "facorio" (missing a t) is
// the site's actual, long-standing project name, not a typo introduced here.
// Confirmed against fbe.teoxoy.com's own source, which fetches the same URL.
async function fetchFromFactorioprints(url: string): Promise<string> {
  const pathParts = new URL(url).pathname.split("/").filter(Boolean);
  const id = pathParts[1]; // /view/<id>
  if (!id) {
    throw new Error(`Could not find a blueprint id in factorioprints URL: ${url}`);
  }
  const data = (await fetchText(
    `https://facorio-blueprints.firebaseio.com/blueprints/${id}.json`,
  ).then((text) => JSON.parse(text))) as { blueprintString?: string };
  if (!data.blueprintString) {
    throw new Error(`No blueprint found on factorioprints for id "${id}".`);
  }
  return data.blueprintString;
}

// factoriobin.com has no public JSON API: the raw blueprint string lives at a
// permalink under cdn.factoriobin.com whose path isn't derivable from the
// post URL alone (it embeds a random suffix), so the post page has to be
// fetched and the permalink scraped out of its "View"/"Copy" button href.
const FACTORIOBIN_PERMALINK = /href="(https:\/\/cdn\.factoriobin\.com\/perma\/bp\/[^"]+\.txt)"/;

async function fetchFromFactoriobin(url: string): Promise<string> {
  const html = await fetchText(url);
  const match = FACTORIOBIN_PERMALINK.exec(html);
  if (!match) {
    throw new Error(`Could not find a blueprint string permalink on factoriobin page: ${url}`);
  }
  return fetchText(match[1]);
}

/** Fetches the raw blueprint string from a supported blueprint-hosting site URL. */
export async function fetchBlueprintFromUrl(url: string): Promise<FetchedBlueprint> {
  const hostname = hostnameOf(url);
  const site = hostname.split(".")[0];

  switch (site) {
    case "factorioprints":
      return { blueprintString: await fetchFromFactorioprints(url), site };
    case "factoriobin":
      return { blueprintString: await fetchFromFactoriobin(url), site };
    default:
      throw new Error(
        `Unsupported blueprint host "${hostname}". Supported: factorioprints.com, factoriobin.com.`,
      );
  }
}
