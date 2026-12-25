// effects: pure
/**
 * The typed admin API client, built from the resource table
 * (src/shared/admin-api-resources.ts). One flat function per verb. Each takes
 * the transport, the resource entry, and the call's arguments. Every success
 * response is validated against the entry's envelope schema before it is
 * returned. A malformed answer throws with the resource named and the fields
 * valibot rejected. A non-2xx status throws an AdminApiError whose
 * message carries the status and the server's error text.
 *
 * The transport carries the auth and the HTTP mechanics.
 */

import * as v from "valibot";
import {
  type AdminApiChild,
  type AdminApiCustomRoute,
  type AdminApiDeleteAnswer,
  type AdminApiDeleteBody,
  type AdminApiResource,
  adminApiCustomRouteTakesId,
  adminApiIdParam,
  DeleteAnswerSchema,
} from "#shared/admin-api-resources.ts";
import { namedError } from "#shared/named-error.ts";
import { requireValue } from "#shared/required-value.ts";
import { parseOrThrow } from "#shared/validation/parse.ts";

/** What the server answered: the parsed body, and the status when the
 *  transport can see it (the curl bridge cannot — it throws on failure). */
export type AdminApiResponse = { data: unknown; status?: number };

/** The request every transport receives: the method, the table-built path,
 *  and the JSON body when the verb takes one. */
export type AdminApiRequest = {
  body?: unknown;
  method: "DELETE" | "GET" | "POST" | "PUT";
  path: string;
};

export type AdminApiTransport = (
  options: AdminApiRequest,
) => Promise<AdminApiResponse>;

/** The server refused the request (a non-2xx status), or the transport
 *  failed before one existed. The message carries the status and the
 *  server's own error text. `status` and `data` keep the raw answer for
 *  callers that map statuses or read error fields. */
export class AdminApiError extends namedError("AdminApiError") {
  constructor(
    readonly data: unknown,
    readonly status: number | undefined,
  ) {
    super(AdminApiErrorMessage(data, status));
  }
}

const AdminApiErrorMessage = (data: unknown, status: number | undefined) => {
  const detail = (data as { error?: unknown } | undefined)?.error;
  if (typeof detail === "string") return `${detail} (status ${status})`;
  return `admin api request failed (status ${status})`;
};

/** The server answered a success status, but the body does not fit the
 *  contract's envelope for the resource. `status` keeps the HTTP status the
 *  transport saw, so callers can report which answer was malformed. */
export class AdminApiSchemaError extends namedError("AdminApiSchemaError") {
  constructor(
    message: string,
    readonly status: number | undefined,
  ) {
    super(message);
  }
}

/** Validate one success envelope, naming the resource and the rejected
 *  fields when the server answers something the contract does not describe. */
const parseEnvelope = <T>(
  resource: string,
  schema: v.GenericSchema<T>,
  response: AdminApiResponse,
): T =>
  parseOrThrow(schema, response.data, (issues) => {
    const details = issues
      .map((issue) => `${v.getDotPath(issue) ?? ""}: ${issue.message}`)
      .join("; ");
    return new AdminApiSchemaError(
      `admin api ${resource} response failed validation: ${details}`,
      response.status,
    );
  });

/** Fail any non-2xx answer before any envelope validation runs. */
const refuseErrorStatus = (response: AdminApiResponse): void => {
  if (
    response.status !== undefined &&
    (response.status < 200 || response.status >= 300)
  ) {
    throw new AdminApiError(response.data, response.status);
  }
};

const rootPath = (entry: AdminApiResource, id: number): string =>
  `/api/admin/${entry.path}/${id}`;

/** One round trip: send the request, refuse a non-2xx answer, then validate
 *  the envelope. Every verb below shares this tail. */
const request = async <T>(
  transport: AdminApiTransport,
  resource: string,
  schema: v.GenericSchema<T>,
  options: AdminApiRequest,
): Promise<T> => {
  const response = await transport(options);
  refuseErrorStatus(response);
  return parseEnvelope(resource, schema, response);
};

/** The HTTP method each root verb answers with. */
const ROOT_METHODS = {
  create: "POST",
  list: "GET",
  update: "PUT",
} as const;

type RootVerb = keyof typeof ROOT_METHODS;

/** One root-resource call: the path follows the verb (the collection for
 *  list and create, the row's id segment for the rest). */
const rootCall = async <T>(
  transport: AdminApiTransport,
  entry: AdminApiResource,
  verb: RootVerb,
  schema: v.GenericSchema<T>,
  id: number | undefined,
  body: unknown,
): Promise<T> => {
  const path =
    verb === "list" || verb === "create"
      ? `/api/admin/${entry.path}`
      : rootPath(
          entry,
          requireValue(id, `admin api ${entry.path} ${verb} needs id`),
        );
  return request(transport, entry.path, schema, {
    body,
    method: ROOT_METHODS[verb],
    path,
  });
};

/** One row: GET /api/admin/{path}/:id. */
export const adminApiGet = async <E extends AdminApiResource>(
  transport: AdminApiTransport,
  entry: E,
  id: number,
): Promise<Row<E>> =>
  request(transport, entry.path, entry.singleSchema, {
    method: "GET",
    path: rootPath(entry, id),
  });

/** One confirmed delete: DELETE /api/admin/{path}/:id with the shared
 *  confirmation body. The answer is the shared `{status}` envelope. */
export const adminApiDelete = async (
  transport: AdminApiTransport,
  entry: AdminApiResource,
  id: number,
  body: AdminApiDeleteBody,
): Promise<AdminApiDeleteAnswer> =>
  request(transport, entry.path, DeleteAnswerSchema, {
    body,
    method: "DELETE",
    path: rootPath(entry, id),
  });

/** The row shape a resource's single envelope carries. */
type Row<E extends AdminApiResource> = v.InferOutput<E["singleSchema"]>;

/** The parsed output of a schema, or unknown when none is declared. */
type SchemaOutput<S> = S extends v.GenericSchema ? v.InferOutput<S> : unknown;

/** The body a create sends: the entry's declared schema, or unknown when the
 *  resource carries none and the server owns the validation. */
type CreateBody<E extends AdminApiResource> = SchemaOutput<
  E["createBodySchema"]
>;

/** The body an update sends, under the same rule. */
type UpdateBody<E extends AdminApiResource> = SchemaOutput<
  E["updateBodySchema"]
>;

/** The list envelope a resource's collection route carries. */
type ListResponse<E extends AdminApiResource> = v.InferOutput<
  NonNullable<E["listSchema"]>
>;

/** The response shape a child create route validates. */
type ChildResponse<
  E extends AdminApiResource & { children: Record<string, AdminApiChild> },
  K extends keyof E["children"] & string,
> = v.InferOutput<E["children"][K]["responseSchema"]>;

/** The response shape a custom route validates, or unknown when the
 *  resource or route key is not statically known. */
type CustomRouteResponse<E extends AdminApiResource, Key extends string> =
  E["custom"] extends Record<string, AdminApiCustomRoute>
    ? Key extends keyof E["custom"]
      ? v.InferOutput<E["custom"][Key]["responseSchema"]>
      : unknown
    : unknown;

/** List one resource: GET /api/admin/{path}. A resource that serves no
 *  collection route carries no list schema. A list call against it is a
 *  caller bug that fails loudly. It never sends a route the server 404s. */
export const adminApiList = async <E extends AdminApiResource>(
  transport: AdminApiTransport,
  entry: E,
): Promise<ListResponse<E>> => {
  const listSchema = entry.listSchema;
  if (listSchema === undefined) {
    throw new Error(`admin api ${entry.path} serves no list route`);
  }
  return rootCall(transport, entry, "list", listSchema, undefined, undefined);
};

/** List one resource through an explicit list schema. Use this read when a
 *  caller must accept a server that answers a smaller row than the resource
 *  entry declares. */
export const adminApiListWithSchema = async <T>(
  transport: AdminApiTransport,
  entry: AdminApiResource,
  schema: v.GenericSchema<T>,
): Promise<T> =>
  request(transport, entry.path, schema, {
    method: "GET",
    path: `/api/admin/${entry.path}`,
  });

/** One write: POST creates on the collection, PUT updates the row. The body
 *  type follows the entry's declared schema for that verb. */
export const adminApiWrite = async <
  E extends AdminApiResource,
  V extends "create" | "update",
>(
  transport: AdminApiTransport,
  entry: E,
  verb: V,
  id: V extends "create" ? undefined : number,
  body: V extends "create" ? CreateBody<E> : UpdateBody<E>,
): Promise<Row<E>> =>
  rootCall(transport, entry, verb, entry.singleSchema, id, body);

const childEntry = (
  entry: AdminApiResource,
  childKey: string,
): AdminApiChild => {
  const child = entry.children?.[childKey];
  if (!child) {
    throw new Error(`admin api ${entry.path} has no ${childKey} child`);
  }
  return child;
};

const childPath = (
  entry: AdminApiResource,
  child: AdminApiChild,
  parentId: number,
  childId?: number,
): string =>
  childId === undefined
    ? `/api/admin/${entry.path}/${parentId}/${child.path}`
    : `/api/admin/${entry.path}/${parentId}/${child.path}/${childId}`;

/** The HTTP method each child verb answers with. */
const CHILD_METHODS = {
  create: "POST",
  delete: "DELETE",
  update: "PUT",
} as const;

type ChildVerb = keyof typeof CHILD_METHODS;

/** One child call: the verb picks the method and the path's last segment.
 *  A write answers with the parent envelope — an option write answers with
 *  the whole attribute. The delete answers with the shared `{status}`
 *  envelope. `childId` is absent for a create. */
export const adminApiChildCall = async (
  transport: AdminApiTransport,
  entry: AdminApiResource,
  verb: ChildVerb,
  childKey: string,
  parentId: number,
  childId: number | undefined,
  body: unknown,
): Promise<unknown> => {
  const child = childEntry(entry, childKey);
  return request(
    transport,
    `${entry.label} ${childKey}`,
    verb === "delete" ? DeleteAnswerSchema : child.responseSchema,
    {
      body,
      method: CHILD_METHODS[verb],
      path: childPath(entry, child, parentId, childId),
    },
  );
};

/** Create one child row: POST /api/admin/{path}/:parentId/{child}. The
 *  answer is the parent envelope — an option write answers with the whole
 *  attribute. */
export const adminApiChildCreate = async <
  E extends AdminApiResource & {
    children: Record<string, AdminApiChild>;
    label: string;
    path: string;
  },
  K extends keyof E["children"] & string,
>(
  transport: AdminApiTransport,
  entry: E,
  childKey: K,
  parentId: number,
  body: unknown,
): Promise<ChildResponse<E, K>> =>
  adminApiChildCall(
    transport,
    entry,
    "create",
    childKey,
    parentId,
    undefined,
    body,
  ) as Promise<ChildResponse<E, K>>;

/** One server-side custom route: the table's method, subpath, and id param.
 *  A filter route can send query parameters (`external_id`, `link_type`). A
 *  write route can send a JSON body. A route whose subpath has no id param
 *  takes no id. Return the response that the route schema validates. */
export function adminApiCustomRoute<
  E extends AdminApiResource,
  Key extends string,
>(
  transport: AdminApiTransport,
  entry: E,
  routeKey: Key,
  id: number | undefined,
  query?: Readonly<Record<string, string>>,
  body?: unknown,
): Promise<CustomRouteResponse<E, Key>>;
export async function adminApiCustomRoute(
  transport: AdminApiTransport,
  entry: AdminApiResource,
  routeKey: string,
  id: number | undefined,
  query: Readonly<Record<string, string>> = {},
  body?: unknown,
): Promise<unknown> {
  const route = entry.custom?.[routeKey];
  if (!route) {
    throw new Error(`admin api ${entry.path} has no ${routeKey} custom route`);
  }
  if (adminApiCustomRouteTakesId(entry, route) !== (id !== undefined)) {
    throw new Error(
      `admin api ${entry.path} ${routeKey} custom route ${
        id === undefined ? "needs" : "takes no"
      } id`,
    );
  }
  const queryString = new URLSearchParams(query).toString();
  const subpath = route.subpath.replace(
    `:${adminApiIdParam(entry.label, entry.idParam)}`,
    String(id),
  );
  return request(transport, entry.path, route.responseSchema, {
    body,
    method: route.method,
    path: `/api/admin/${entry.path}/${subpath}${
      queryString === "" ? "" : `?${queryString}`
    }`,
  });
}
