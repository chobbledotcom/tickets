/**
 * The Bunny calls a preview site needs, on the staging account. Shared Bunny
 * DB, edge-script, and pull-zone operations come from `#shared/bunny-*` bound
 * to the staging client. Code upload and publish reuse the deploy script.
 */

import * as v from "valibot";
import {
  type BunnyIo,
  clientFor,
  getScript,
  type PullZoneId,
  ScriptSchema,
  scriptDetails,
} from "#scripts/bunny-api.ts";
import { configureSiteCache } from "#scripts/bunny-site-cache.ts";
import { deployScriptCode } from "#scripts/deploy-edge-lib.ts";
import { nullableOr } from "#scripts/read-json.ts";
import {
  type BunnyClient,
  bunnyVoidResult,
  deleteBunny,
  listBunnyPages,
  plainBunnyResult,
} from "#shared/bunny-api.ts";
import { bunnyDbClient } from "#shared/bunny-db.ts";
import {
  listEdgeScriptSecretsImpl,
  requestCreateEdgeScript,
  setEdgeScriptSecretImpl,
} from "#shared/bunny-edge-script.ts";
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

const listScripts = (client: BunnyClient): Promise<Result<ScriptRef[]>> =>
  listBunnyPages(
    client,
    (page) => `/compute/script?page=${page}&perPage=${SCRIPTS_PER_PAGE}`,
    ScriptListSchema,
    "List scripts",
    (answer) => ({
      hasMore: answer.HasMoreItems,
      items: answer.Items.map(({ Id, Name }) => ({ id: Id, name: Name })),
    }),
  );

const createScript = async (
  client: BunnyClient,
  name: string,
  code: string,
): Promise<Result<ScriptDetails & { id: ScriptId }>> => {
  const created = plainBunnyResult(
    await requestCreateEdgeScript(
      name,
      code,
      CreatedScriptSchema,
      "Create script",
      client,
    ),
  );
  if (!created.ok) return created;
  const details = scriptDetails(created.value, "Create script");
  return details.ok
    ? okResult({ ...details.value, id: created.value.Id })
    : details;
};

const listSecretNames = async (
  client: BunnyClient,
  id: ScriptId,
): Promise<Result<string[]>> => {
  const listed = await listEdgeScriptSecretsImpl(id, client);
  return listed.ok
    ? okResult(listed.secrets.map((secret) => secret.Name))
    : errorResult(listed.error);
};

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
  db: ReturnType<typeof bunnyDbClient>,
  name: string,
): Promise<Result<DatabaseId>> => {
  const regions = await db.getRegions();
  if (!regions.ok) return regions;
  const [region] = regions.value.primaryRegions;
  if (region === undefined) {
    return errorResult("Get database config listed no primary region.");
  }
  const created = await db.create(name, { primary: [region], replicas: [] });
  return created.ok
    ? okResult(v.parse(DatabaseIdSchema, created.value))
    : created;
};

/** The preview calls, bound to one account key and one fetch. */
export const previewApi = (io: BunnyIo) => {
  const client = clientFor(io);
  const db = bunnyDbClient(client);
  return {
    configureZone: async (id: PullZoneId) =>
      bunnyVoidResult(await configureSiteCache(io, id, "apply")),
    createDatabase: (name: string) => createDatabase(db, name),
    createScript: (name: string, code: string) =>
      createScript(client, name, code),
    databaseNamedOrNull: (name: string) =>
      namedOrNull(db.list({ id: DatabaseIdSchema, name: v.string() }), name),
    databaseUrl: db.getUrl,
    deleteDatabase: db.remove,
    deletePullZone: (id: PullZoneId) =>
      deleteBunny(client, `/pullzone/${id}`, "Delete pull zone"),
    deleteScript: (id: ScriptId) =>
      deleteBunny(client, `/compute/script/${id}`, "Delete script"),
    deployCode: (id: ScriptId, code: string) => deployCode(io, id, code),
    getScript: (id: ScriptId) => getScript(io, id),
    issueDatabaseToken: db.generateToken,
    listSecretNames: (id: ScriptId) => listSecretNames(client, id),
    scriptNamedOrNull: (name: string) => namedOrNull(listScripts(client), name),
    setSecret: async (id: ScriptId, name: string, value: string) =>
      bunnyVoidResult(await setEdgeScriptSecretImpl(id, name, value, client)),
  };
};

export type PreviewApi = ReturnType<typeof previewApi>;
