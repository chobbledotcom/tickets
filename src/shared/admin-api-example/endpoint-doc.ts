/**
 * The pieces every documented endpoint is built from: what a documented
 * endpoint looks like, and how its example bodies are written out.
 */

import * as v from "valibot";
import { requiredMapValue } from "#fp";
import { DeleteBodySchema } from "#shared/admin-api-delete.ts";
import {
  ADMIN_API_RESOURCES,
  type AdminApiChild,
  type AdminApiCustomRoute,
  type AdminApiResource,
  type AdminApiResourceName,
  type AdminApiServes,
  adminApiIdParam,
  adminApiServes,
} from "#shared/admin-api-resources.ts";
import type { EnabledFeatures } from "#shared/admin-features.ts";
import { withoutKeys } from "#shared/fp-records.ts";
import { apiRoutesByKey } from "#shared/records/api-routes.ts";
import type { DeleteBody } from "#shared/rest/crud-parsers.ts";
import {
  apiClosedFields,
  closedFields,
  featureClosedKeys,
  type WriteAccess,
} from "#shared/rest/field-specs.ts";
import {
  type FieldDocRow,
  type FieldDocs,
  schemaRows,
  specFieldDocs,
} from "./field-docs.ts";

export type EndpointDoc = {
  method: string;
  path: string;
  description: string;
  /** The fields the request body takes. Absent on a route with no body. */
  fields?: readonly FieldDocRow[];
  request?: string;
  response: string;
};

/** Example bodies are read on a page, so they stay indented. */
export const json = (data: unknown): string => JSON.stringify(data, null, 2);

/** One item's text renamed when it equals `from`, unchanged otherwise — the
 *  "after a rename" example bodies, which keep every other field. */
const renameOneText = <Item extends { text: string }>(
  items: readonly Item[],
  from: string,
  to: string,
): Item[] =>
  items.map((item) => ({ ...item, text: item.text === from ? to : item.text }));

/** One child surface: its resource in the resource table, and its key
 *  among the children of that resource. */
type ChildRef<Children> = readonly [
  entry: AdminApiResource & { children: Children },
  childKey: keyof Children & string,
];

/** The documented base path of one child write route: the parent's id param
 *  and the child segment both come from the resource table. */
export const childDocBase = <Children extends Record<string, AdminApiChild>>(
  ...[entry, childKey]: ChildRef<Children>
): string => {
  const child = entry.children[childKey];
  return `/api/admin/${entry.path}/:${adminApiIdParam(entry.label, entry.idParam)}/${child.path}`;
};

/** Validate an example value against `schema` when one is declared, returning
 *  the original JSON text so normalizing codecs do not alter wire examples. */
export const validatedJson = (
  schema: v.GenericSchema | undefined,
  value: unknown,
): string => {
  if (schema !== undefined) v.parse(schema, value);
  return json(value);
};

/** Build lazy documented endpoints for the create, update, and delete verbs of
 *  a resource or child surface. */
const surfaceWriteRoutes = (
  [base, byId]: readonly [string, string],
  [create, update, del]: readonly [string, string, string],
  fields: FieldDocs,
  [createBody, updateBody, deleteBody]: readonly [
    unknown,
    unknown,
    () => DeleteBody,
  ],
  [created, updated]: readonly [unknown, unknown],
  schemas: {
    createBodySchema?: v.GenericSchema;
    deleteBodySchema?: v.GenericSchema;
    updateBodySchema?: v.GenericSchema;
  },
  responseSchema: v.GenericSchema | undefined,
): readonly (readonly [
  "create" | "update" | "delete",
  () => EndpointDoc,
])[] => [
  ...(
    [
      [
        "create",
        "POST",
        base,
        create,
        fields.create,
        schemas.createBodySchema,
        createBody,
        created,
      ],
      [
        "update",
        "PUT",
        byId,
        update,
        fields.update,
        schemas.updateBodySchema,
        updateBody,
        updated,
      ],
    ] as const
  ).map(
    ([route, method, path, description, rows, bodySchema, body, response]) =>
      [
        route,
        () => ({
          description,
          fields: rows,
          method,
          path,
          request: validatedJson(bodySchema, body),
          response: validatedJson(responseSchema, response),
        }),
      ] as const,
  ),
  [
    "delete",
    () => deleteDoc(byId, del, deleteBody(), schemas.deleteBodySchema),
  ],
];

/** One documented delete: the confirmation in, a plain ok out. */
const deleteDoc = (
  path: string,
  description: string,
  body: DeleteBody,
  schema: v.GenericSchema = DeleteBodySchema,
): EndpointDoc => ({
  description,
  method: "DELETE",
  path,
  request: validatedJson(schema, body),
  response: json({ status: "ok" }),
});

/** A child surface whose write body the resource table declares. */
type ChildWithBody = AdminApiChild & {
  createBodySchema: v.GenericSchema;
  updateBodySchema: v.GenericSchema;
};

const schemaFieldDocs = (
  createSchema: v.GenericSchema,
  updateSchema: v.GenericSchema,
  closed: ReadonlySet<string> = new Set(),
): FieldDocs => {
  const create = schemaRows(createSchema, closed);
  return {
    create,
    update:
      createSchema === updateSchema ? create : schemaRows(updateSchema, closed),
  };
};

/** The three write entries of one child surface: add, change, delete.
 *  The resource table supplies the paths and fields for each verb.
 *  `desc` is [create, update, delete]. */
export const childWriteDocs = <Children extends Record<string, ChildWithBody>>(
  [entry, childKey]: ChildRef<Children>,
  c: {
    createBody: unknown;
    created: unknown;
    deleteBody: DeleteBody;
    desc: [string, string, string];
    updateBody: unknown;
    updated: unknown;
  },
): EndpointDoc[] => {
  const child = entry.children[childKey];
  const base = childDocBase(entry, childKey);
  return surfaceWriteRoutes(
    [base, `${base}/:${child.idParam}`],
    c.desc,
    schemaFieldDocs(child.createBodySchema, child.updateBodySchema),
    [c.createBody, c.updateBody, () => c.deleteBody],
    [c.created, c.updated],
    child,
    child.responseSchema,
  ).map(([, build]) => build());
};

/** The three write entries of a list of choices under a record: the options
 *  of an attribute, or the answers of a question. The record holds the list
 *  under the child key. The add puts `added` last. The rename changes one
 *  text, and the delete confirms the text as it was. */
export const choiceWriteDocs = <
  Children extends Record<string, ChildWithBody>,
  Choice extends { text: string },
>(
  [entry, childKey]: ChildRef<Children>,
  c: {
    added: Choice;
    desc: [string, string, string];
    record: Record<keyof Children & string, readonly Choice[]> &
      Record<string, unknown>;
    rename: readonly [from: string, to: string];
  },
): EndpointDoc[] => {
  const [from, to] = c.rename;
  const choices = c.record[childKey];
  const answerWith = (list: readonly Choice[]) => ({
    [entry.label.toLowerCase()]: { ...c.record, [childKey]: list },
  });
  return childWriteDocs([entry, childKey], {
    createBody: { text: c.added.text },
    created: answerWith([...choices, c.added]),
    deleteBody: { confirm_identifier: from },
    desc: c.desc,
    updateBody: { text: to },
    updated: answerWith(renameOneText(choices, from, to)),
  });
};

/** The keys of one resource that the docs leave out for one viewer. The
 *  viewer cannot set a `closed` key. An answer leaves out a `hidden` key,
 *  because its feature is off. */
export type DocKeys = {
  closed: ReadonlySet<string>;
  hidden: ReadonlySet<string>;
};

const NO_KEYS: DocKeys = { closed: new Set(), hidden: new Set() };

/** The keys the docs of one resource leave out. The rules are the access
 *  rules that the server reads, from `entry.access` or `entry.fields`. A
 *  resource that declares neither closes no key. */
export const docKeysOf = (
  entry: AdminApiResource,
  access: WriteAccess | undefined,
): DocKeys => {
  const rules = entry.access === undefined ? entry.fields : entry.access;
  if (rules === undefined) return NO_KEYS;
  if (access === undefined) {
    throw new Error(
      `${entry.label} declares its fields, so its docs need the access of the viewer`,
    );
  }
  return {
    closed: new Set(apiClosedFields(closedFields(rules, access)).keys()),
    hidden: new Set(featureClosedKeys(rules, access.features)),
  };
};

/** The field rows of one resource. A field list on its table entry gives its
 *  declared fields, merged with any extra keys from its body schemas.
 *  Otherwise the two body schemas in the resource table give them. */
const resourceFieldDocs = (
  entry: AdminApiResource,
  closed: ReadonlySet<string>,
): FieldDocs => {
  const { createBodySchema, fields, updateBodySchema, updateRequiredKeys } =
    entry;
  if (fields !== undefined) {
    return specFieldDocs(fields, closed, {
      create: createBodySchema,
      update: updateBodySchema,
      updateRequired: updateRequiredKeys,
    });
  }
  if (createBodySchema === undefined || updateBodySchema === undefined) {
    throw new Error(
      `${entry.label} has no declared field list and no body schemas`,
    );
  }
  return schemaFieldDocs(createBodySchema, updateBodySchema, closed);
};

/** The delete confirmation body. When absent, confirms a non-blank `example.name`. */
const confirmBody = (
  example: object,
  deleteBody: DeleteBody | undefined,
  label: string,
): DeleteBody => {
  if (deleteBody !== undefined) return deleteBody;
  const name = (example as { name?: unknown }).name;
  if (typeof name === "string" && name.trim() !== "") {
    return { confirm_identifier: name };
  }
  throw new Error(`${label} needs deleteBody when its example has no name`);
};

/** What the docs of one resource are built from. */
export type CrudDocsParts = {
  entry: AdminApiResource;
  example: object;
  createBody: object;
  updateBody: object;
  /** The delete confirmation body. Absent confirms `example.name`. */
  deleteBody?: DeleteBody;
  desc: [string, string, string, string, string];
  /** What the list answers beside its rows. */
  listExtras?: Record<string, unknown>;
  /** Fields a brand-new record always has, whatever the caller sent — the
   * running totals that only bookings can move. */
  freshRecord?: Record<string, number>;
  /** The record a create answers with. The default merges the create body over
   *  the example, which is right when every body field is a stored field. A
   *  body that carries something else — a file's bytes, for one — passes its
   *  own answer. */
  createResponse?: Record<string, unknown>;
  /** Values the server changes after an update, such as the new revision. */
  updatedRecord?: Record<string, unknown>;
  /** What the stored defaults give a new record where the create body is
   * silent, for fields whose default differs from the example record. */
  newRecordDefaults?: Record<string, unknown>;
};

/** The five standard admin-CRUD doc entries for a resource. The paths, the
 *  id param, the two envelope keys, and the body fields come from the
 *  resource table. The docs therefore cannot disagree with the server.
 *  `access` is the write access of the viewer. A resource with a declared
 *  field list needs it. The docs leave out each key that the viewer cannot
 *  set. They also leave out each answer key whose feature is off.
 *  Descriptions are passed in, because they carry per-resource wording such
 *  as the holiday's owner-only note. `desc` is [list, get, create, update,
 *  delete]. */
export const crudDocsFor =
  (access?: WriteAccess) =>
  (c: CrudDocsParts): EndpointDoc[] => {
    const base = `/api/admin/${c.entry.path}`;
    const byId = `${base}/:${adminApiIdParam(c.entry.label, c.entry.idParam)}`;
    const singular = c.entry.label.toLowerCase();
    const { closed, hidden } = docKeysOf(c.entry, access);
    const example = withoutKeys(hidden)(c.example);
    const openOf = withoutKeys(closed);
    const createBody = openOf(c.createBody);
    const updateBody = openOf(c.updateBody);
    const listResponse = { ...c.listExtras, [c.entry.path]: [example] };
    const answerData = (...changes: unknown[]) => ({
      [singular]: Object.assign({}, example, ...changes),
    });
    const oneData = answerData();
    // An update answers with the record as it now reads. A create answers with
    // the record as just stored: what the caller sent, over the defaults, with
    // nothing yet booked against it.
    const updatedData = answerData(updateBody, c.updatedRecord ?? {});
    const createdData =
      c.createResponse === undefined
        ? answerData(c.newRecordDefaults ?? {}, createBody, c.freshRecord ?? {})
        : { [singular]: c.createResponse };
    const fields = resourceFieldDocs(c.entry, closed);
    const [list, get, create, update, del] = c.desc;
    const routes: readonly (readonly [
      keyof AdminApiServes,
      () => EndpointDoc,
    ])[] = [
      [
        "list",
        () => ({
          description: list,
          method: "GET",
          path: base,
          response: validatedJson(c.entry.listSchema, listResponse),
        }),
      ],
      [
        "get",
        () => ({
          description: get,
          method: "GET",
          path: byId,
          response: validatedJson(c.entry.singleSchema, oneData),
        }),
      ],
      ...surfaceWriteRoutes(
        [base, byId],
        [create, update, del],
        fields,
        [
          createBody,
          updateBody,
          () => confirmBody(example, c.deleteBody, c.entry.label),
        ],
        [createdData, updatedData],
        c.entry,
        c.entry.singleSchema,
      ),
    ];
    // The docs follow the routes the resource serves, in the order above.
    return routes.flatMap(([route, build]) =>
      adminApiServes(c.entry, route) ? [build()] : [],
    );
  };

/** The doc entries of a resource with no declared field list. Such a
 *  resource closes no key, so its docs need no viewer. */
export const crudDocs = crudDocsFor();

/** Who can call the routes of a record: every admin, or the owner alone. */
type RecordCallers = "owner" | "staff";

/** The five route descriptions of a record that needs no words of its own.
 *  `one` is the record with its article, such as "a holiday". */
const recordDesc = (
  one: string,
  many: string,
  callers: RecordCallers,
): CrudDocsParts["desc"] => {
  const [note, lead] =
    callers === "owner" ? [" (owner only)", "owner only, "] : ["", ""];
  return [
    `List all ${many}${note}`,
    `Get ${one} by ID${note}`,
    `Create ${one}${note}`,
    `Update ${one} (${lead}all fields optional)`,
    `Delete ${one} (${lead}requires name confirmation)`,
  ];
};

/** The doc entries of a record whose route descriptions follow the common
 *  wording. The resource table gives the record by its path. */
export const recordDocsFor =
  (access: WriteAccess) =>
  (
    path: AdminApiResourceName,
    one: string,
    parts: Omit<CrudDocsParts, "desc" | "entry">,
    callers: RecordCallers = "staff",
  ): EndpointDoc[] =>
    crudDocsFor(access)({
      ...parts,
      desc: recordDesc(one, path.replaceAll("-", " "), callers),
      entry: ADMIN_API_RESOURCES[path],
    });

/** One viewer's view of the docs: what the viewer can write on this site,
 *  and the admin features that are on. */
export type DocsView = {
  access: WriteAccess;
  features: EnabledFeatures;
};

/** Use the destination of each operation, including custom routes. */
export const shownFor = ({ features }: DocsView) => {
  const routes = apiRoutesByKey();
  return ({ method, path }: EndpointDoc): boolean => {
    const route = requiredMapValue(routes, `${method} ${path}`);
    return route.features.every((key) => features[key]);
  };
};

/** Build one documented custom route from its resource-table declaration. */
export const customRouteDoc =
  (resourcePath: string) =>
  <Route extends AdminApiCustomRoute>(
    route: Route,
    description: string,
    response: v.InferInput<Route["responseSchema"]>,
    request?: Route["bodySchema"] extends v.GenericSchema
      ? v.InferInput<Route["bodySchema"]>
      : never,
  ): EndpointDoc => ({
    description,
    method: route.method,
    path: `/api/admin/${resourcePath}${route.subpath && `/${route.subpath}`}`,
    response: json(v.parse(route.responseSchema, response)),
    ...(route.bodySchema !== undefined && request !== undefined
      ? {
          fields: schemaRows(route.bodySchema),
          request: json(v.parse(route.bodySchema, request)),
        }
      : {}),
  });
