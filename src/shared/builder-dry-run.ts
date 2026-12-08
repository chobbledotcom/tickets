/**
 * Test-only dry run for the external calls a site build makes.
 *
 * With `SITE_BUILD_DRY_RUN` set, site-build provider calls return canned bodies
 * without network access. The subrequest budget still charges the call under
 * the real call's label. Canned bodies run through the same parsers as live
 * answers. Unmapped URLs, or runs with the flag off, perform real calls. A
 * dry-run environment without credentials fails loudly on any unmapped call.
 */

import { makeCounter } from "#shared/counter.ts";
import { envFlag } from "#shared/env.ts";
import { type FetchResult, fetchText } from "#shared/fetch.ts";
import { createBooleanScope } from "#shared/request-scoped.ts";
import { countExternalSubrequest } from "#shared/subrequest-budget.ts";

/** True when the site-build surface answers without network. */
export const siteBuildDryRunEnabled = envFlag("SITE_BUILD_DRY_RUN");

/** The synthetic release asset the dry run's own release lookup hands back —
 * the one asset URL the update side also keeps canned. */
export const DRY_RUN_RELEASE_ASSET_URL =
  "https://dry-run.invalid/bunny-script.ts";

/** Each canned build draws the next number, so no two dry-run sites share an
 * id, a hostname, or a database URL. */
const dryRunIds = makeCounter(1);

/** A canned 200 for one endpoint's body text. */
const cannedResponse = (text: string): FetchResult => ({
  headers: new Headers(),
  ok: true,
  status: 200,
  text,
});

const okBody = (): string => "{}";
const BUNNY_DB_REGIONS = /^https:\/\/api\.bunny\.net\/database\/v1\/config$/;
const BUNNY_DB_CREATE = /^https:\/\/api\.bunny\.net\/database\/v2\/databases$/;
const BUNNY_DB_GET =
  /^https:\/\/api\.bunny\.net\/database\/v2\/databases\/[^/?#]+$/;
const DB_GET_URL_PREFIX = "https://api.bunny.net/database/v2/databases/";
const BUNNY_DB_TOKEN =
  /^https:\/\/api\.bunny\.net\/database\/v2\/databases\/[^/?#]+\/auth\/generate$/;
const BUNNY_SCRIPT_CREATE = /^https:\/\/api\.bunny\.net\/compute\/script$/;
const BUNNY_SCRIPT_ACTION =
  /^https:\/\/api\.bunny\.net\/compute\/script\/[^/?#]+\/(code|publish|secrets|variables)$/;
const BUNNY_PULL_ZONE = /^https:\/\/api\.bunny\.net\/pullzone\/\d+$/;
/** The canned release's asset, so the build's bundle download dry-runs too. */
const DRY_RUN_RELEASE_ASSET = new RegExp(
  `^${DRY_RUN_RELEASE_ASSET_URL.replaceAll(".", "\\.")}$`,
);

/** One mapped endpoint's canned body builder. */
type CannedBody = (url: string) => string;

/** Whether the active call belongs to a site build. SITE_BUILD_DRY_RUN only
 * answers a build's external calls. The same builder also runs live admin
 * actions, such as saving a support message. A canned success there falsely
 * reports a write that Bunny never received. */
const insideSiteBuild = createBooleanScope();

/** Run `fn` as a site build so its external calls can use dry-run answers. */
export const runWithSiteBuildScope = insideSiteBuild.runUnder;

/** The canned answers for the site-build surface, tried in order. Each pattern
 * anchors the exact Bunny origin and path shape its caller builds, so a
 * near-miss URL stays real and fails loudly without credentials. */
const CANNED_BODIES: readonly (readonly [RegExp, CannedBody])[] = [
  [BUNNY_DB_TOKEN, () => JSON.stringify({ token: "dry-run-db-token" })],
  [
    BUNNY_DB_REGIONS,
    () =>
      JSON.stringify({
        primary_regions: [{ id: "eu-west-1" as const }],
        replica_regions: [{ id: "eu-west-1" as const }],
      }),
  ],
  [BUNNY_DB_CREATE, () => JSON.stringify({ db_id: String(dryRunIds.next()) })],
  [
    BUNNY_DB_GET,
    (url) => {
      // The pattern matched, so the prefix is present and the tail is the id.
      const dbId = url.slice(DB_GET_URL_PREFIX.length);
      return JSON.stringify({
        db: {
          db_id: dbId,
          name: "Dry run",
          url: `libsql://dry-run-${dbId}.invalid`,
        },
      });
    },
  ],
  [
    BUNNY_SCRIPT_CREATE,
    () => {
      const id = dryRunIds.next();
      return JSON.stringify({
        DefaultHostname: `dry-run-${id}.invalid`,
        Id: id,
        LinkedPullZones: [{ Id: id }],
      });
    },
  ],
  [BUNNY_SCRIPT_ACTION, okBody],
  [BUNNY_PULL_ZONE, okBody],
  [DRY_RUN_RELEASE_ASSET, () => "export {}; // dry-run site build"],
];

/** Run one site-build call. Inside a build scope with the flag on and a mapped
 * URL, charge the budget and return the canned body. Otherwise run the real
 * fetch with `init()`. */
export const dryRunOrFetchText = (
  url: string,
  init: () => RequestInit,
): Promise<FetchResult> => {
  if (!siteBuildDryRunEnabled() || !insideSiteBuild.read()) {
    return fetchText(url, init());
  }
  const mapped = CANNED_BODIES.find(([pattern]) => pattern.test(url));
  if (mapped === undefined) return fetchText(url, init());
  countExternalSubrequest(`fetch ${new URL(url).origin}`);
  return Promise.resolve(cannedResponse(mapped[1](url)));
};
