/** Turso platform API client used by site provisioning and database migration. */

import * as v from "valibot";
import { type ListedDatabase, requireListedDatabase } from "#db/host.ts";
import {
  type ApiRequestInit,
  defineApiClient,
  faultNamingError,
} from "#shared/api-client.ts";
import {
  getTursoApiToken,
  getTursoGroup,
  getTursoOrganization,
  tursoDatabaseSlug,
} from "#shared/config.ts";
import { errorMessage } from "#shared/error-message.ts";
import { type FetchResult, jsonHeaders } from "#shared/fetch.ts";
import { apiFaultText, paramFault } from "#shared/param-faults.ts";
import type {
  CreateDatabaseFn,
  DatabaseCredentials,
  DatabaseProviderApi,
} from "#shared/provider-types.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { NonEmptyTextSchema } from "#shared/validation/string.ts";

const TURSO_API_BASE = "https://api.turso.tech";

const TursoHostnameSchema = v.pipe(
  NonEmptyTextSchema,
  v.check((value) => {
    try {
      const url = new URL(`https://${value}`);
      return url.hostname === value && url.port === "";
    } catch {
      return false;
    }
  }),
);
const TursoDatabaseSchema = v.object({
  DbId: NonEmptyTextSchema,
  Hostname: TursoHostnameSchema,
  Name: NonEmptyTextSchema,
});
const CreateTursoDatabaseSchema = v.object({ database: TursoDatabaseSchema });
const TursoTokenSchema = v.object({ jwt: NonEmptyTextSchema });
const TursoOrganizationsSchema = v.array(
  v.object({ slug: NonEmptyTextSchema }),
);
const TursoDatabaseListSchema = v.object({
  databases: v.array(TursoDatabaseSchema),
});
const TursoGroupsSchema = v.object({
  groups: v.array(v.object({ name: NonEmptyTextSchema })),
});

export interface CreateTursoDatabaseRequest {
  group: string;
  name: string;
  organization: string;
  seed?: "database_upload";
}

export interface TursoDatabaseCredentials extends DatabaseCredentials {
  name: string;
}

/** One key call that names a database in an organization. */
type DatabaseKeyFn<Value> = (
  organization: string,
  name: string,
) => Promise<Result<Value>>;

export interface TursoApi {
  createDatabase(
    request: CreateTursoDatabaseRequest,
  ): Promise<Result<TursoDatabaseCredentials>>;
  databaseExists(organization: string, name: string): Promise<Result<boolean>>;
  deleteDatabase(organization: string, name: string): Promise<Result<void>>;
  listGroups(organization: string): Promise<Result<string[]>>;
  listOrganizations(): Promise<Result<string[]>>;
}

/** The calls that replace one database's key. Only key rotation asks them. */
interface TursoDatabaseKeyApi {
  /** Make every token for one database stop working. */
  invalidateDatabaseTokens: DatabaseKeyFn<void>;
  /** One new full-access token for one database. */
  issueDatabaseToken: DatabaseKeyFn<string>;
  listDatabases(organization: string): Promise<Result<ListedDatabase[]>>;
}

const databasePath = (organization: string, name = ""): string =>
  `/v1/organizations/${encodeURIComponent(organization)}/databases${
    name ? `/${encodeURIComponent(name)}` : ""
  }`;

const namesFrom = <Entry>(
  entries: Entry[],
  getName: (entry: Entry) => string,
): string[] => entries.map(getName);

/** Build a Turso client around one platform API token. The optional signal
 * cancels in-flight requests. Cleanup deletes always ignore it so an
 * incomplete destination can still be removed after an interrupt. */
export const createTursoApi = (
  apiToken: string,
  signal?: AbortSignal,
): TursoApi & TursoDatabaseKeyApi => {
  const client = defineApiClient({
    baseUrl: TURSO_API_BASE,
    headers: () => jsonHeaders({ Authorization: `Bearer ${apiToken}` }),
    unreadableError: faultNamingError,
  });
  /** The init an interruptible call carries: the caller's own, plus the
   * abort signal when there is one. */
  const withSignal = (init: ApiRequestInit): ApiRequestInit =>
    signal === undefined ? init : { ...init, signal };

  /** Delete one database. The call carries no abort signal, so an interrupt
   * never prevents removal of an incomplete destination. */
  const deleteDatabase = (
    organization: string,
    name: string,
  ): Promise<Result<void>> =>
    client.send(
      databasePath(organization, tursoDatabaseSlug(name)),
      { method: "DELETE" },
      "Delete database",
    );

  /** Read the body of a call that already changed the platform. An unreadable
   * body fails the whole step, so its message names the step. */
  const readChanged = <Output>(
    response: FetchResult,
    schema: v.GenericSchema<unknown, Output>,
    label: string,
  ): Result<Output> => {
    const body = client.read(response, schema, label);
    return body.ok
      ? body
      : errorResult(
          apiFaultText(paramFault("step", label, `failed: ${body.error}`)),
        );
  };

  const cleanUpFailedCreate = async (
    organization: string,
    name: string,
    failure: string,
  ): Promise<Result<never>> => {
    try {
      const cleanup = await deleteDatabase(organization, name);
      return cleanup.ok
        ? errorResult(failure)
        : errorResult(
            apiFaultText(
              paramFault(
                "cleanup",
                `${failure}.`,
                `Cleanup also failed: ${cleanup.error}`,
              ),
            ),
          );
    } catch (error) {
      return errorResult(
        apiFaultText(
          paramFault(
            "cleanup",
            `${failure}.`,
            `Cleanup also failed: ${errorMessage(error)}`,
          ),
        ),
      );
    }
  };

  const postCreateRequest = (
    request: CreateTursoDatabaseRequest,
    name: string,
  ): Promise<Result<FetchResult>> =>
    client.fetch(
      databasePath(request.organization),
      withSignal({
        body: JSON.stringify({
          group: request.group,
          name,
          ...(request.seed ? { seed: { type: request.seed } } : {}),
        }),
        method: "POST",
      }),
      "Create database",
    );

  /** Fetch one Turso list and answer its entries, or report the failure. */
  const readList = async <Output, Entry>(
    path: string,
    schema: v.GenericSchema<unknown, Output>,
    label: string,
    entriesOf: (output: Output) => Entry[],
  ): Promise<Result<Entry[]>> => {
    const list = await client.request(path, withSignal({}), schema, label);
    return list.ok ? okResult(entriesOf(list.value)) : list;
  };

  /** Ask the platform for one new full-access token for a database. */
  const generateToken: DatabaseKeyFn<string> = async (organization, name) => {
    const label = "Generate database token";
    try {
      const issued = await client.fetch(
        `${databasePath(organization, name)}/auth/tokens?authorization=full-access`,
        withSignal({ method: "POST" }),
        label,
      );
      if (!issued.ok) return issued;
      const token = readChanged(issued.value, TursoTokenSchema, label);
      return token.ok ? okResult(token.value.jwt) : token;
    } catch (error) {
      return errorResult(
        apiFaultText(
          paramFault("step", label, `failed: ${errorMessage(error)}`),
        ),
      );
    }
  };

  const createDatabase = async (
    request: CreateTursoDatabaseRequest,
  ): Promise<Result<TursoDatabaseCredentials>> => {
    const name = tursoDatabaseSlug(request.name);
    let created: Result<FetchResult>;
    try {
      created = await postCreateRequest(request, name);
    } catch (error) {
      return errorResult(
        apiFaultText(
          paramFault(
            "step",
            "Create database",
            `failed: ${errorMessage(error)}`,
          ),
        ),
      );
    }
    if (!created.ok) return created;
    const body = readChanged(
      created.value,
      CreateTursoDatabaseSchema,
      "Create database",
    );
    if (!body.ok) {
      return await cleanUpFailedCreate(request.organization, name, body.error);
    }
    const { database } = body.value;
    if (database.Name !== name) {
      return errorResult(
        apiFaultText(
          paramFault(
            "name",
            "Create database",
            `returned an unexpected name: ${database.Name}`,
          ),
        ),
      );
    }
    const dbUrl = `libsql://${database.Hostname}`;
    const token = await generateToken(request.organization, name);
    if (!token.ok) {
      return await cleanUpFailedCreate(request.organization, name, token.error);
    }
    return okResult({
      dbToken: token.value,
      dbUrl,
      name,
    });
  };

  return {
    createDatabase,
    databaseExists: async (organization, name) => {
      const found = await client.send(
        databasePath(organization, tursoDatabaseSlug(name)),
        withSignal({}),
        "Check database",
        { notFound: false },
      );
      return found.ok ? okResult(found.value !== false) : found;
    },
    deleteDatabase,
    invalidateDatabaseTokens: (organization, name) =>
      client.send(
        `${databasePath(organization, name)}/auth/rotate`,
        withSignal({ method: "POST" }),
        "Rotate database key",
      ),
    issueDatabaseToken: generateToken,
    listDatabases: (organization) =>
      readList(
        databasePath(organization),
        TursoDatabaseListSchema,
        "List Turso databases",
        ({ databases }) =>
          databases.map((database) => ({
            host: database.Hostname,
            id: database.Name,
          })),
      ),
    listGroups: (organization) =>
      readList(
        `/v1/organizations/${encodeURIComponent(organization)}/groups`,
        TursoGroupsSchema,
        "List Turso groups",
        ({ groups }) => namesFrom(groups, (group) => group.name),
      ),
    listOrganizations: () =>
      readList(
        "/v1/organizations",
        TursoOrganizationsSchema,
        "List Turso organizations",
        (organizations) =>
          namesFrom(organizations, (organization) => organization.slug),
      ),
  };
};

const createDatabaseImpl: CreateDatabaseFn = (name) =>
  createTursoApi(getTursoApiToken()).createDatabase({
    group: getTursoGroup(),
    name,
    organization: getTursoOrganization(),
  });

/** One call on the database a site's address reaches, with the client, the
 * organization, and the database's own id. */
type ListedDatabaseCall<Value> = (
  api: TursoApi & TursoDatabaseKeyApi,
  organization: string,
  databaseId: string,
) => Promise<Result<Value>>;

/** Run one key call against the database a site reaches, found in this
 * organization. Each step finds it again, because the two steps are separate
 * requests. */
const databaseKeyCall = async <Value>(
  dbUrl: string,
  run: ListedDatabaseCall<Value>,
): Promise<Result<Value>> => {
  const organization = getTursoOrganization();
  const api = createTursoApi(getTursoApiToken());
  const database = requireListedDatabase(
    await api.listDatabases(organization),
    dbUrl,
    "Turso",
  );
  if (!database.ok) return database;
  return run(api, organization, database.value.id);
};

/** Bind a provider step to the shared database lookup. */
const providerKeyStep =
  <Value>(run: ListedDatabaseCall<Value>) =>
  (dbUrl: string): Promise<Result<Value>> =>
    databaseKeyCall(dbUrl, run);

export const tursoDbProvider: DatabaseProviderApi = {
  createDatabase: createDatabaseImpl,
  invalidateDatabaseTokens: providerKeyStep((api, organization, id) =>
    api.invalidateDatabaseTokens(organization, id),
  ),
  issueDatabaseToken: providerKeyStep((api, organization, id) =>
    api.issueDatabaseToken(organization, id),
  ),
};
