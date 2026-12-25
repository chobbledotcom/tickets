import * as v from "valibot";
import { parseCommand, type Table } from "#cli/commands.ts";
import { CliError, EXIT_CODES } from "#cli/errors.ts";
import type { RunDeps } from "#cli/run.ts";
import type { AdminApiRequest } from "#shared/admin-api-client.ts";
import {
  ADMIN_API_RESOURCES,
  type AdminApiResource,
} from "#shared/admin-api-resources.ts";

const partBodySchema = v.object({ label: v.string() });

/** A resource the production table does not carry, so CLI tests can prove
 *  describe and the parser read the table they are handed. */
export const gadgetEntry: AdminApiResource = {
  children: {
    parts: {
      createBodySchema: partBodySchema,
      idParam: "partId",
      path: "parts",
      responseSchema: v.looseObject({ gadget: v.unknown() }),
      updateBodySchema: partBodySchema,
    },
  },
  createBodySchema: v.object({
    name: v.string(),
    size: v.optional(v.number()),
  }),
  custom: {
    recalibrate: {
      method: "POST",
      responseSchema: v.unknown(),
      subpath: ":gadgetId/recalibrate",
    },
  },
  label: "Gadget",
  listSchema: v.looseObject({ gadgets: v.array(v.unknown()) }),
  path: "gadgets",
  singleSchema: v.looseObject({ gadget: v.unknown() }),
};

export const testTable: Table = {
  ...ADMIN_API_RESOURCES,
  gadgets: gadgetEntry,
};

export const testConfig = {
  apiHostname: "https://tickets.example.com",
  apiKey: "key",
};

/** One described body of fields, from rows of name, type, requiredness, and
 *  the item type of an array. */
export const fieldsBody = (
  ...fields: readonly (readonly [
    name: string,
    type: string,
    required: boolean,
    itemType?: string,
  ])[]
) => ({
  body: {
    fields: fields.map(([name, type, required, itemType]) => ({
      ...(itemType === undefined ? {} : { items: { type: itemType } }),
      name,
      required,
      type,
    })),
    kind: "fields",
  },
});

/** One transport that answers every call with one canned body and records
 *  the requests it received. */
export const recordingTransport = (
  answer: unknown,
  status = 200,
): { requests: AdminApiRequest[]; transport: RunDeps["transport"] } => {
  const requests: AdminApiRequest[] = [];
  return {
    requests,
    transport: async (request) => {
      requests.push(request);
      return { data: answer, status };
    },
  };
};

/** The runner deps one CLI test needs, with per-test overrides. */
export const runDeps = (
  table: Table,
  transport: RunDeps["transport"],
  overrides: Partial<RunDeps> = {},
): RunDeps => ({
  config: async () => testConfig,
  readStdin: async () => "{}",
  table,
  transport,
  ...overrides,
});

/** Parse one command, or answer the usage error's exit code and message. */
export const parseOrUsage = (
  args: string[],
): { code: number; message: string } => {
  try {
    parseCommand(testTable, args);
    throw new Error(`expected a usage error for ${args.join(" ")}`);
  } catch (error) {
    if (!(error instanceof CliError)) throw error;
    return { code: EXIT_CODES[error.kind], message: error.message };
  }
};
