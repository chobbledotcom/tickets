/** The agent's describe document: every resource's verbs, bodies, children,
 *  and custom routes, read off the admin api table. */
import type * as v from "valibot";
import { DeleteBodySchema } from "#shared/admin-api-delete.ts";
import {
  type AdminApiChild,
  type AdminApiCustomRoute,
  type AdminApiResource,
  adminApiCustomRouteTakesId,
  adminApiIdParam,
  adminApiServes,
} from "#shared/admin-api-resources.ts";
import { type SchemaShape, schemaShape } from "#shared/rest/schema-shape.ts";
import { customBodySchema } from "./commands.ts";

/** One body field as describe reports it: its name, its JSON type, and
 *  whether a write must carry it. */
export type FieldDoc = {
  items?: { type: string };
  fields?: FieldDoc[];
  name: string;
  required: boolean;
  type: string;
};

/** One verb's body: the table's fields, or the note that the server owns
 *  the validation. */
export type BodyDoc =
  | { fields: FieldDoc[]; kind: "fields" }
  | { kind: "server" };

/** Read one field's JSON type and nested shape off its schema shape. A shape
 *  the walker cannot name answers "unknown" rather than a guess. */
const fieldDoc = (
  name: string,
  shape: SchemaShape,
  required: boolean,
): FieldDoc => {
  switch (shape.kind) {
    case "optional":
      // An optional key a write may omit; a nullable key must travel, so its
      // requiredness stays as it is.
      return fieldDoc(name, shape.of, false);
    case "nullable":
      return fieldDoc(name, shape.of, required);
    case "array":
      return {
        items: { type: fieldDoc("", shape.item, true).type },
        name,
        required,
        type: "array",
      };
    case "object":
      return {
        fields: fieldsOf(shape.entries),
        name,
        required,
        type: "object",
      };
    case "boolean":
    case "number":
    case "string":
      return { name, required, type: shape.kind };
    case "whole_number":
    case "whole_number_range":
      return { name, required, type: "number" };
    case "picklist":
    case "unknown":
      return { name, required, type: "unknown" };
  }
};

const fieldsOf = (entries: Record<string, SchemaShape>): FieldDoc[] =>
  Object.entries(entries).map(([name, shape]) => fieldDoc(name, shape, true));

/** One verb's body document, read off the schema the table declares. A body
 *  schema the table carries must be an object schema; anything else is a
 *  table bug the CLI refuses. */
const bodyDoc = (schema: v.GenericSchema | undefined): BodyDoc => {
  if (!schema) return { kind: "server" };
  const shape = schemaShape(schema);
  if (shape.kind !== "object") {
    throw new Error(
      "a body schema in the admin api table must be an object schema",
    );
  }
  return { fields: fieldsOf(shape.entries), kind: "fields" };
};

export type VerbDoc = { body?: BodyDoc };

export type ChildDoc = {
  idParam: string;
  path: string;
  verbs: Record<"create" | "delete" | "update", VerbDoc>;
};

export type CustomRouteDoc = VerbDoc & { method: string; subpath: string };

const describeCustom = (route: AdminApiCustomRoute): CustomRouteDoc => {
  const schema = customBodySchema(route);
  return {
    ...(schema ? { body: bodyDoc(schema) } : {}),
    method: route.method,
    subpath: route.subpath,
  };
};

export type ResourceDoc = {
  children: Record<string, ChildDoc>;
  customRoutes: Record<string, CustomRouteDoc>;
  idParam?: string;
  label: string;
  path: string;
  /** The standard verbs the resource serves, keyed by verb. A create-only
   *  resource lists only `create`. */
  verbs: Partial<
    Record<"create" | "delete" | "get" | "list" | "update", VerbDoc>
  >;
};

export type DescribeDoc = { resources: Record<string, ResourceDoc> };

const describeVerbs = (entry: AdminApiResource): ResourceDoc["verbs"] => ({
  ...(adminApiServes(entry, "create")
    ? { create: { body: bodyDoc(entry.createBodySchema) } }
    : {}),
  ...(adminApiServes(entry, "delete")
    ? { delete: { body: bodyDoc(DeleteBodySchema) } }
    : {}),
  ...(adminApiServes(entry, "get") ? { get: {} } : {}),
  ...(adminApiServes(entry, "list") ? { list: {} } : {}),
  ...(adminApiServes(entry, "update")
    ? { update: { body: bodyDoc(entry.updateBodySchema) } }
    : {}),
});

/** Whether the resource serves any route addressed by a row id. */
const resourceTakesId = (
  entry: AdminApiResource,
  children: Record<string, AdminApiChild>,
  custom: Record<string, AdminApiCustomRoute>,
): boolean =>
  adminApiServes(entry, "get") ||
  adminApiServes(entry, "update") ||
  adminApiServes(entry, "delete") ||
  Object.keys(children).length > 0 ||
  Object.values(custom).some((route) =>
    adminApiCustomRouteTakesId(entry, route),
  );

/** One resource's describe document, read off the table. */
export const describeResource = (entry: AdminApiResource): ResourceDoc => {
  const children: Record<string, AdminApiChild> = entry.children ?? {};
  const custom: Record<string, AdminApiCustomRoute> = entry.custom ?? {};
  return {
    children: Object.fromEntries(
      Object.entries(children).map(([key, child]) => [
        key,
        {
          idParam: child.idParam,
          path: child.path,
          verbs: {
            create: { body: bodyDoc(child.createBodySchema) },
            delete: {
              body: bodyDoc(child.deleteBodySchema ?? DeleteBodySchema),
            },
            update: { body: bodyDoc(child.updateBodySchema) },
          },
        },
      ]),
    ),
    customRoutes: Object.fromEntries(
      Object.entries(custom).map(([key, route]) => [
        key,
        describeCustom(route),
      ]),
    ),
    ...(resourceTakesId(entry, children, custom)
      ? { idParam: adminApiIdParam(entry.label, entry.idParam) }
      : {}),
    label: entry.label,
    path: entry.path,
    verbs: describeVerbs(entry),
  };
};

/** The describe document for the resources one describe command names, read
 *  off the table. */
export const describeEntries = (
  entries: readonly [string, AdminApiResource][],
): DescribeDoc => ({
  resources: Object.fromEntries(
    entries.map(([name, entry]) => [name, describeResource(entry)]),
  ),
});
