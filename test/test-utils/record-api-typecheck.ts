/** Deno check reads these calls. The test runner does not load this file. */

import type {
  ADMIN_API_RESOURCES,
  AdminApiResource,
} from "#shared/admin-api-resources.ts";
import type { ShadowedCustomRoutes } from "#shared/rest/crud-api-types.ts";
import type { recordApi } from "#shared/rest/record-api.ts";
import type { okResult } from "#shared/result.ts";
import type { unused, WidgetRecord } from "#test-utils/record-api.ts";

declare const routesFor: typeof recordApi;
declare const record: WidgetRecord;
declare const handler: typeof unused;
declare const input: typeof okResult;

const options = { create: handler, delete: handler, update: handler };

routesFor(record, {
  childHandlers: {
    // @ts-expect-error The entry declares only the options child.
    answers: options,
    options,
  },
  customHandlers: {
    archive: handler,
    // @ts-expect-error The entry declares no publish route.
    publish: handler,
  },
  sideEffect: {
    // @ts-expect-error The validator prepares text, not a number.
    persist: (_tx, _id, _value: number) => Promise.resolve(),
    validate: () => Promise.resolve(input("prepared")),
  },
  stripKeys: [
    "name",
    // @ts-expect-error Widget rows have no secret column.
    "secret",
  ],
  toCreateInput: (body) => {
    // @ts-expect-error The create schema has no description field.
    const { description: _description } = body;
    return input({ name: body.name });
  },
  toUpdateInput: () => input({ name: "Widget" }),
});

const base = {
  childHandlers: { options },
  customHandlers: { archive: handler },
  toCreateInput: () => input({ name: "Widget" }),
};

// @ts-expect-error A declared PUT requires an update strategy.
routesFor(record, base);
// @ts-expect-error A PUT cannot run both a row mapper and a command.
routesFor(record, {
  ...base,
  existsForUpdate: () => Promise.resolve(true),
  toUpdateInput: base.toCreateInput,
  updateFromBody: () => Promise.resolve({ kind: "not-found" } as const),
});

/** Pin that no resource's custom routes shadow a standard single-row verb. */
declare function assertNever<_T extends never>(): void;
assertNever<ShadowedCustomRoutes<typeof ADMIN_API_RESOURCES>>();

type ShadowingTable = {
  readonly widgets: {
    readonly custom: {
      readonly delete: {
        readonly method: "DELETE";
        readonly subpath: ":widgetId";
      };
    };
    readonly label: "Widget";
    readonly path: "widgets";
    readonly singleSchema: AdminApiResource["singleSchema"];
  };
};

// @ts-expect-error A custom DELETE :widgetId shadows the standard delete verb.
assertNever<ShadowedCustomRoutes<ShadowingTable>>();
