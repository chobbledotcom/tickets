/**
 * Bunny Database API client — creates and provisions libSQL databases.
 * Used by the site builder to automatically provision a database for each new site.
 *
 * API base: https://api.bunny.net/database
 * Auth: AccessKey header (same BUNNY_API_KEY as CDN API)
 */

import * as v from "valibot";
import {
  addressHost,
  type ListedDatabase,
  requireListedDatabase,
} from "#db/host.ts";
import { iterateUntilAsync } from "#fp";
import { defineApiClient } from "#shared/api-client.ts";
import {
  BUNNY_DB_STORAGE_REGION,
  databasePageSchema,
} from "#shared/bunny-answers.ts";
import { bunnyDryRunFetch } from "#shared/bunny-api.ts";
import { getBunnyApiKey } from "#shared/config.ts";
import { jsonHeaders } from "#shared/fetch.ts";
import { collectItemsAsync } from "#shared/fp-cells.ts";
import {
  type CreateDatabaseFn,
  type DatabaseProviderApi,
  databaseTokenFromResponse,
  type InvalidateDatabaseTokensFn,
  type IssueDatabaseTokenFn,
} from "#shared/provider-types.ts";
import { okResult, type Result } from "#shared/result.ts";
import { stringFields } from "#shared/validation/string.ts";

const DB_API_BASE = "https://api.bunny.net/database";

/** The shared Bunny Database client: AccessKey auth, the Bunny `Message`
 * error key, and the site-build dry-run seam. */
const dbClient = defineApiClient({
  baseUrl: DB_API_BASE,
  errorKeys: ["Message"],
  fetchImpl: bunnyDryRunFetch,
  headers: () => jsonHeaders({ AccessKey: getBunnyApiKey() }),
});

/** One region Bunny reports it can host a database node in. */
const RegionConfigSchema = v.object({ id: v.string() });

/** The regions Bunny will accept, from GET /database/v1/config. */
const DbConfigResponseSchema = v.object({
  primary_regions: v.array(RegionConfigSchema),
  replica_regions: v.array(RegionConfigSchema),
});

type RegionConfig = v.InferOutput<typeof RegionConfigSchema>;

const CreateDbResponseSchema = v.object({ db_id: v.string() });

const GetDbResponseSchema = v.object({
  db: v.object({
    db_id: v.string(),
    name: v.string(),
    url: v.string(),
  }),
});

/** One page of the account's databases, with the address each one answers on. */
const ListDbResponseSchema = databasePageSchema(stringFields("id", "url"));

/** Databases per page the list walk asks for. */
const LIST_PAGE_SIZE = 50;

/** The first page a list walk asks for. */
const FIRST_PAGE = 1;

/** Just the node IDs from a list of regions Bunny reported. */
const regionIds = (regions: RegionConfig[]): string[] =>
  regions.map((region) => region.id);

/**
 * Ask Bunny which database regions it will accept right now. A new database
 * then runs on every one of Bunny's servers instead of a fixed list. Reading
 * the live config means new Bunny regions are used automatically, with no code
 * change needed when Bunny adds a server.
 */
const getAllRegions = async (): Promise<
  Result<{ primaryRegions: string[]; replicaRegions: string[] }>
> => {
  const config = await dbClient.request(
    "/v1/config",
    { method: "GET" },
    DbConfigResponseSchema,
    "Get database config",
  );
  if (!config.ok) return config;
  return okResult({
    primaryRegions: regionIds(config.value.primary_regions),
    replicaRegions: regionIds(config.value.replica_regions),
  });
};

/** Ask Bunny for one new full-access token for a database. A reply that
 * carries no token throws, as the provider broke its own contract. */
const generateToken = async (dbId: string): Promise<Result<string>> => {
  const tokenRes = await dbClient.fetch(
    `/v2/databases/${encodeURIComponent(dbId)}/auth/generate`,
    {
      body: JSON.stringify({ authorization: "full-access", expires_at: null }),
      method: "PUT",
    },
    "Generate database token",
  );
  return tokenRes.ok
    ? okResult(databaseTokenFromResponse(tokenRes.value.text, "token"))
    : tokenRes;
};

/** Every database on the account, walked page by page. */
const listDatabases = async (): Promise<Result<ListedDatabase[]>> => {
  const { items, result } = await collectItemsAsync<
    ListedDatabase,
    Result<void>
  >((emit) =>
    iterateUntilAsync<number, Result<void>>(FIRST_PAGE, async (page) => {
      const listed = await dbClient.request(
        `/v2/databases?page=${page}&per_page=${LIST_PAGE_SIZE}`,
        { method: "GET" },
        ListDbResponseSchema,
        "List databases",
      );
      if (!listed.ok) return { done: true, value: listed };
      for (const database of listed.value.databases) {
        emit({ host: addressHost(database.url), id: database.id });
      }
      return listed.value.page_info.has_more_items
        ? { done: false, next: page + 1 }
        : { done: true, value: okResult(undefined) };
    }),
  );
  return result.ok ? okResult(items) : result;
};

/**
 * Create a new Bunny database with the given name.
 * Returns the database URL and a full-access token.
 */
const createDatabaseImpl: CreateDatabaseFn = async (name) => {
  // 1. Find every region Bunny will accept, so the database runs everywhere
  const regions = await getAllRegions();
  if (!regions.ok) {
    return regions;
  }

  // 2. Create the database with all of Bunny's nodes as primaries and replicas
  const created = await dbClient.request(
    "/v2/databases",
    {
      body: JSON.stringify({
        name,
        primary_regions: regions.value.primaryRegions,
        replicas_regions: regions.value.replicaRegions,
        storage_region: BUNNY_DB_STORAGE_REGION,
      }),
      method: "POST",
    },
    CreateDbResponseSchema,
    "Create database",
  );
  if (!created.ok) return created;
  const dbId = created.value.db_id;

  // 3. Fetch database details to get the connection URL
  const details = await dbClient.request(
    `/v2/databases/${encodeURIComponent(dbId)}`,
    { method: "GET" },
    GetDbResponseSchema,
    "Get database",
  );
  if (!details.ok) return details;
  const dbUrl = details.value.db.url;

  // 4. Generate a full-access token
  const token = await generateToken(dbId);
  if (!token.ok) return token;

  return okResult({ dbToken: token.value, dbUrl });
};

/** The database a site reaches, as Bunny lists it. */
const databaseAt = async (dbUrl: string): Promise<Result<ListedDatabase>> =>
  requireListedDatabase(await listDatabases(), dbUrl, "Bunny");

/** Run one key step against the database a site reaches, found in this
 * account. */
const keyStep = async <Value>(
  dbUrl: string,
  run: (databaseId: string) => Promise<Result<Value>>,
): Promise<Result<Value>> => {
  const database = await databaseAt(dbUrl);
  if (!database.ok) return database;
  return run(database.value.id);
};

const invalidateDatabaseTokensImpl: InvalidateDatabaseTokensFn = (dbUrl) =>
  keyStep(dbUrl, (id) =>
    dbClient.send(
      `/v2/databases/${encodeURIComponent(id)}/auth/revoke`,
      { method: "POST" },
      "Revoke database tokens",
    ),
  );

const issueDatabaseTokenImpl: IssueDatabaseTokenFn = (dbUrl) =>
  keyStep(dbUrl, generateToken);

export const bunnyDbProvider: DatabaseProviderApi = {
  createDatabase: createDatabaseImpl,
  invalidateDatabaseTokens: invalidateDatabaseTokensImpl,
  issueDatabaseToken: issueDatabaseTokenImpl,
};
