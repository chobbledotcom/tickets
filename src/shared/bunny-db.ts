/**
 * Bunny Database API client — creates and provisions libSQL databases.
 * Used by both the site builder (default site client) and preview scripts
 * (staging client passed explicitly).
 */

import * as v from "valibot";
import {
  addressHost,
  type ListedDatabase,
  requireListedDatabase,
} from "#db/host.ts";
import type { ApiRequestInit } from "#shared/api-client.ts";
import {
  type BunnyClient,
  bunnyClient,
  bunnyInit,
  deleteBunny,
  listBunnyPages,
  plainBunnyResult,
  sendBunny,
} from "#shared/bunny-api.ts";
import {
  type CreateDatabaseFn,
  type DatabaseProviderApi,
  databaseTokenFromResponse,
} from "#shared/provider-types.ts";
import { okResult, type Result } from "#shared/result.ts";
import { stringFields } from "#shared/validation/string.ts";

/** The storage region Bunny's database API needs. Bunny exposes only
 * `eu-west-1` and `us-east-1`. */
const BUNNY_DB_STORAGE_REGION = "eu-west-1";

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
    url: v.string(),
  }),
});

/** One page of the database list: the databases, each shaped by `row`, and
 * whether more pages follow. */
const databasePageSchema = <Row extends v.ObjectEntries>(row: Row) =>
  v.object({
    databases: v.array(v.object(row)),
    page_info: v.object({ has_more_items: v.boolean() }),
  });

type RowOf<Row extends v.ObjectEntries> = v.InferOutput<
  v.ObjectSchema<Row, undefined>
>;

/** Databases per page the list walk asks for. */
const LIST_PAGE_SIZE = 50;

/** Path for one database resource, or a sub-action under it. */
const databasePath = (dbId: string, part = ""): string =>
  `/database/v2/databases/${encodeURIComponent(dbId)}${part}`;

/** Just the node IDs from a list of regions Bunny reported. */
const regionIds = (regions: RegionConfig[]): string[] =>
  regions.map((region) => region.id);

/** Bunny Database API operations bound to one Bunny client. Defaults to the
 * site client. Preview scripts pass the staging client. */
export const bunnyDbClient = (client: BunnyClient = bunnyClient) => {
  const request = async <T, Out>(
    path: string,
    init: ApiRequestInit,
    schema: v.GenericSchema<unknown, T>,
    label: string,
    map: (value: T) => Out,
  ): Promise<Result<Out>> => {
    const answer = plainBunnyResult(
      await client.request(path, init, schema, label),
    );
    return answer.ok ? okResult(map(answer.value)) : answer;
  };

  return {
    create: (
      name: string,
      regions: { primary: string[]; replicas: string[] },
    ): Promise<Result<string>> =>
      request(
        "/database/v2/databases",
        bunnyInit(
          "POST",
          JSON.stringify({
            name,
            primary_regions: regions.primary,
            replicas_regions: regions.replicas,
            storage_region: BUNNY_DB_STORAGE_REGION,
          }),
        ),
        CreateDbResponseSchema,
        "Create database",
        (created) => created.db_id,
      ),
    generateToken: async (dbId: string): Promise<Result<string>> => {
      const tokenRes = plainBunnyResult(
        await client.fetch(
          databasePath(dbId, "/auth/generate"),
          bunnyInit(
            "PUT",
            JSON.stringify({ authorization: "full-access", expires_at: null }),
          ),
          "Generate database token",
        ),
      );
      return tokenRes.ok
        ? okResult(databaseTokenFromResponse(tokenRes.value.text, "token"))
        : tokenRes;
    },
    getRegions: (): Promise<
      Result<{ primaryRegions: string[]; replicaRegions: string[] }>
    > =>
      request(
        "/database/v1/config",
        bunnyInit("GET"),
        DbConfigResponseSchema,
        "Get database config",
        (config) => ({
          primaryRegions: regionIds(config.primary_regions),
          replicaRegions: regionIds(config.replica_regions),
        }),
      ),
    getUrl: (dbId: string): Promise<Result<string>> =>
      request(
        databasePath(dbId),
        bunnyInit("GET"),
        GetDbResponseSchema,
        "Get database",
        (details) => details.db.url,
      ),
    list: <Row extends v.ObjectEntries>(
      rowSchema: Row,
    ): Promise<Result<RowOf<Row>[]>> =>
      listBunnyPages(
        client,
        (page) =>
          `/database/v2/databases?page=${page}&per_page=${LIST_PAGE_SIZE}`,
        databasePageSchema(rowSchema),
        "List databases",
        (answer) => ({
          hasMore: answer.page_info.has_more_items,
          items: answer.databases,
        }),
      ),
    remove: (dbId: string): Promise<Result<void>> =>
      deleteBunny(client, databasePath(dbId), "Delete database"),
    revokeTokens: (dbId: string): Promise<Result<void>> =>
      sendBunny(
        client,
        databasePath(dbId, "/auth/revoke"),
        "POST",
        "Revoke database tokens",
      ),
  };
};

const siteDb = bunnyDbClient();

/** Every database on the site account, mapped to its host and ID. */
const listSiteDatabases = async (): Promise<Result<ListedDatabase[]>> => {
  const listed = await siteDb.list(stringFields("id", "url"));
  return listed.ok
    ? okResult(
        listed.value.map((database) => ({
          host: addressHost(database.url),
          id: database.id,
        })),
      )
    : listed;
};

/**
 * Create a new Bunny database with the given name across all Bunny regions.
 * Returns the database URL and a full-access token.
 */
const createDatabaseImpl: CreateDatabaseFn = async (name) => {
  const regions = await siteDb.getRegions();
  if (!regions.ok) return regions;

  const created = await siteDb.create(name, {
    primary: regions.value.primaryRegions,
    replicas: regions.value.replicaRegions,
  });
  if (!created.ok) return created;
  const dbId = created.value;

  const dbUrl = await siteDb.getUrl(dbId);
  if (!dbUrl.ok) return dbUrl;

  const token = await siteDb.generateToken(dbId);
  if (!token.ok) return token;

  return okResult({ dbToken: token.value, dbUrl: dbUrl.value });
};

/** The database a site reaches, as Bunny lists it. */
const databaseAt = async (dbUrl: string): Promise<Result<ListedDatabase>> =>
  requireListedDatabase(await listSiteDatabases(), dbUrl, "Bunny");

/** Run one key step against the database a site reaches, found in this
 * account. */
const keyStep =
  <Value>(run: (databaseId: string) => Promise<Result<Value>>) =>
  async (dbUrl: string): Promise<Result<Value>> => {
    const database = await databaseAt(dbUrl);
    return database.ok ? run(database.value.id) : database;
  };

export const bunnyDbProvider: DatabaseProviderApi = {
  createDatabase: createDatabaseImpl,
  invalidateDatabaseTokens: keyStep(siteDb.revokeTokens),
  issueDatabaseToken: keyStep(siteDb.generateToken),
};
