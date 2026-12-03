/** Deno check reads these calls. The test runner does not load this file. */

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
    validate: () => Promise.resolve({ value: "prepared" }),
  },
  toCreateInput: (body) => {
    // @ts-expect-error The create schema has no description field.
    const { description: _description } = body;
    return input({ name: body.name });
  },
});
