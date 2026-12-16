/**
 * The Bunny calls a preview site needs, on the staging account. Each call
 * checks the answer against a strict schema, so a changed answer fails in the
 * job log instead of passing on a guess. Code upload and publish reuse the
 * deploy script's calls.
 */

import * as v from "valibot";
import {
  act,
  type BunnyIo,
  clientFor,
  getScript,
  type PullZoneId,
  read,
  ScriptSchema,
  scriptDetails,
} from "#scripts/bunny-api.ts";
import { configureSiteCache } from "#scripts/bunny-site-cache.ts";
import {
  deployScriptCode,
  formatBunnyError,
} from "#scripts/deploy-edge-lib.ts";
import { mapped } from "#scripts/preview/steps.ts";
import { nullableOr } from "#scripts/read-json.ts";
import {
  BUNNY_DB_STORAGE_REGION,
  databasePageSchema,
} from "#shared/bunny-answers.ts";
import { bunnyInit } from "#shared/bunny-api.ts";
import { databaseTokenFromResponse } from "#shared/provider-types.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

/** Each Bunny id has its own type, so a script id cannot be passed where a
 * pull zone id or a database id belongs. A schema makes the id where an answer
 * names it. */
const ScriptIdSchema = v.pipe(integerAtLeast(1), v.brand("ScriptId"));
const DatabaseIdSchema = v.pipe(v.string(), v.brand("DatabaseId"));

export type ScriptId = number & v.Brand<"ScriptId">;
export type { PullZoneId };
export type DatabaseId = string & v.Brand<"DatabaseId">;

export type ScriptRef = { id: ScriptId; name: string };
export type ScriptDetails = {
  defaultHostname: string;
  pullZoneId: PullZoneId;
};
export type DatabaseRef = { id: DatabaseId; name: string };

const SCRIPTS_PER_PAGE = 100;
const DATABASES_PER_PAGE = 50;

const ScriptListSchema = v.object({
  HasMoreItems: v.boolean(),
  Items: nullableOr(
    v.array(v.object({ Id: ScriptIdSchema, Name: v.string() })),
    [],
  ),
});

const CreatedScriptSchema = v.object({
  ...ScriptSchema.entries,
  Id: ScriptIdSchema,
});

const SecretListSchema = v.object({
  Secrets: v.nullable(v.array(v.object({ Name: v.string() }))),
});

const DatabaseListSchema = databasePageSchema({
  id: DatabaseIdSchema,
  name: v.string(),
});

const DatabaseSchema = v.object({ db: v.object({ url: v.string() }) });
const CreatedDatabaseSchema = v.object({ db_id: DatabaseIdSchema });
const DatabaseConfigSchema = v.object({
  primary_regions: v.array(v.object({ id: v.string() })),
});

/** A delete. A thing that is already gone counts as deleted. */
const remove = (io: BunnyIo, label: string, path: string) =>
  act(io, label, "DELETE", path, { missingIsDone: true });

/** One page of a list, as the walk below needs it. */
type Page<Item> = { hasMore: boolean; items: Item[] };

/** Every item of a paged list, one page after another. */
const listPaged = async <Answer, Item>(
  io: BunnyIo,
  label: string,
  pagePath: (page: number) => string,
  schema: v.GenericSchema<unknown, Answer>,
  toPage: (answer: Answer) => Page<Item>,
  page = 1,
  earlier: Item[] = [],
): Promise<Result<Item[]>> => {
  const fetched = mapped(
    await read(io, label, "GET", pagePath(page), schema),
    toPage,
  );
  if (!fetched.ok) return fetched;
  const found = [...earlier, ...fetched.value.items];
  return fetched.value.hasMore
    ? listPaged(io, label, pagePath, schema, toPage, page + 1, found)
    : okResult(found);
};

/** The item with this name, or null. No item is a normal answer: a preview
 * that was not made yet has none. */
const namedOrNull = async <Item extends { name: string }>(
  items: Promise<Result<Item[]>>,
  name: string,
): Promise<Result<Item | null>> => {
  const listed = await items;
  return listed.ok
    ? okResult(listed.value.find((item) => item.name === name) ?? null)
    : listed;
};

const listScripts = (io: BunnyIo): Promise<Result<ScriptRef[]>> =>
  listPaged(
    io,
    "List scripts",
    (page) => `/compute/script?page=${page}&perPage=${SCRIPTS_PER_PAGE}`,
    ScriptListSchema,
    (answer) => ({
      hasMore: answer.HasMoreItems,
      items: answer.Items.map(({ Id, Name }) => ({ id: Id, name: Name })),
    }),
  );

const listDatabases = (io: BunnyIo): Promise<Result<DatabaseRef[]>> =>
  listPaged(
    io,
    "List databases",
    (page) =>
      `/database/v2/databases?page=${page}&per_page=${DATABASES_PER_PAGE}`,
    DatabaseListSchema,
    (answer) => ({
      hasMore: answer.page_info.has_more_items,
      items: answer.databases,
    }),
  );

const createScript = async (
  io: BunnyIo,
  name: string,
  code: string,
): Promise<Result<ScriptDetails & { id: ScriptId }>> => {
  const created = await read(
    io,
    "Create script",
    "POST",
    "/compute/script",
    CreatedScriptSchema,
    { Code: code, CreateLinkedPullZone: true, Name: name, ScriptType: 1 },
  );
  if (!created.ok) return created;
  const details = scriptDetails(created.value, "Create script");
  return details.ok
    ? okResult({ ...details.value, id: created.value.Id })
    : details;
};

const listSecretNames = async (
  io: BunnyIo,
  id: ScriptId,
): Promise<Result<string[]>> =>
  mapped(
    await read(
      io,
      "List secrets",
      "GET",
      `/compute/script/${id}/secrets`,
      SecretListSchema,
    ),
    (answer) => (answer.Secrets ?? []).map((secret) => secret.Name),
  );

const deployCode = async (
  io: BunnyIo,
  id: ScriptId,
  code: string,
): Promise<Result<void>> => {
  const deployed = await deployScriptCode(
    String(id),
    code,
    io.accessKey,
    io.fetchText,
  );
  return deployed.ok ? okResult(undefined) : errorResult(deployed.error);
};

/** A new database in one region, with no replicas. A preview holds test data
 * only, so it does not need the all-region setup that a client site has. */
const createDatabase = async (
  io: BunnyIo,
  name: string,
): Promise<Result<DatabaseId>> => {
  const config = await read(
    io,
    "Get database config",
    "GET",
    "/database/v1/config",
    DatabaseConfigSchema,
  );
  if (!config.ok) return config;
  const [region] = config.value.primary_regions;
  if (region === undefined) {
    return errorResult("Get database config listed no primary region.");
  }
  return mapped(
    await read(
      io,
      "Create database",
      "POST",
      "/database/v2/databases",
      CreatedDatabaseSchema,
      {
        name,
        primary_regions: [region.id],
        replicas_regions: [],
        storage_region: BUNNY_DB_STORAGE_REGION,
      },
    ),
    (answer) => answer.db_id,
  );
};

/** A call about one database, that gives back one value. */
type DatabaseCall<Answer> = (
  io: BunnyIo,
  id: DatabaseId,
) => Promise<Result<Answer>>;

/** The path of one database, or of one part of it. */
const databasePath = (id: DatabaseId, part = ""): string =>
  `/database/v2/databases/${encodeURIComponent(id)}${part}`;

const databaseUrl: DatabaseCall<string> = async (io, id) =>
  mapped(
    await read(io, "Get database", "GET", databasePath(id), DatabaseSchema),
    (answer) => answer.db.url,
  );

/** One new full-access token. A reply with no token throws. */
const issueDatabaseToken: DatabaseCall<string> = async (io, id) => {
  const response = await clientFor(io).raw(
    databasePath(id, "/auth/generate"),
    bunnyInit(
      "PUT",
      JSON.stringify({ authorization: "full-access", expires_at: null }),
    ),
  );
  return response.ok
    ? okResult(databaseTokenFromResponse(response.text, "token"))
    : errorResult(formatBunnyError("Generate database token", response));
};

/** The preview calls, bound to one account key and one fetch. */
export const previewApi = (io: BunnyIo) => ({
  configureZone: (id: PullZoneId) => configureSiteCache(io, id, "apply"),
  createDatabase: (name: string) => createDatabase(io, name),
  createScript: (name: string, code: string) => createScript(io, name, code),
  databaseNamedOrNull: (name: string) => namedOrNull(listDatabases(io), name),
  databaseUrl: (id: DatabaseId) => databaseUrl(io, id),
  deleteDatabase: (id: DatabaseId) =>
    remove(io, "Delete database", databasePath(id)),
  deletePullZone: (id: PullZoneId) =>
    remove(io, "Delete pull zone", `/pullzone/${id}`),
  deleteScript: (id: ScriptId) =>
    remove(io, "Delete script", `/compute/script/${id}`),
  deployCode: (id: ScriptId, code: string) => deployCode(io, id, code),
  getScript: (id: ScriptId) => getScript(io, id),
  issueDatabaseToken: (id: DatabaseId) => issueDatabaseToken(io, id),
  listSecretNames: (id: ScriptId) => listSecretNames(io, id),
  scriptNamedOrNull: (name: string) => namedOrNull(listScripts(io), name),
  setSecret: (id: ScriptId, name: string, value: string) =>
    act(io, `Set secret ${name}`, "PUT", `/compute/script/${id}/secrets`, {
      body: { Name: name, Secret: value },
    }),
});

export type PreviewApi = ReturnType<typeof previewApi>;
