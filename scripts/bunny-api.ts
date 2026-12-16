import * as v from "valibot";
import type { FetchText } from "#scripts/fetch-text.ts";
import { nullableOr, parseJsonSchemaOrNull } from "#scripts/read-json.ts";
import { edgeScriptSchema } from "#shared/bunny-answers.ts";
import { bunnyClientFor, bunnyInit } from "#shared/bunny-api.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { integerAtLeast } from "#shared/validation/number.ts";
import { RequiredTextSchema } from "#shared/validation/string.ts";

export type BunnyIo = { accessKey: string; fetchText: FetchText };

/** Parse a canonical positive safe-integer Bunny script ID from CLI input. */
export const parsePositiveScriptId = (
  value: string | undefined,
): number | null => {
  if (!value || !/^[1-9]\d*$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) ? id : null;
};

// The script fetch returns no headers. The Bunny client reads only status and text.
const NO_HEADERS = new Headers();
const BunnyErrorSchema = v.object({
  Message: RequiredTextSchema,
});

/** Extract the trimmed Bunny error `Message` from JSON response text, or null. */
export const parseBunnyErrorMessage = (text: string): string | null =>
  parseJsonSchemaOrNull(BunnyErrorSchema, text)?.Message ?? null;

export const clientFor = (io: BunnyIo) =>
  bunnyClientFor(io.accessKey, async (url, buildInit) => {
    const response = await io.fetchText(url, buildInit());
    if (response.ok) return { ...response, headers: NO_HEADERS };
    // An unexpected error body can contain zone secrets. Never log it.
    const message = parseBunnyErrorMessage(response.text);
    return {
      ...response,
      headers: NO_HEADERS,
      text:
        message !== null
          ? JSON.stringify({ Message: message })
          : "No Bunny error message.",
    };
  });

/** One request whose JSON answer must match a schema. */
export const read = async <T>(
  io: BunnyIo,
  label: string,
  method: string,
  path: string,
  schema: v.GenericSchema<unknown, T>,
  body?: unknown,
): Promise<Result<T>> => {
  const answer = await clientFor(io).request(
    path,
    bunnyInit(method, body === undefined ? undefined : JSON.stringify(body)),
    schema,
    label,
  );
  return answer.ok ? okResult(answer.value) : errorResult(answer.error.error);
};

/** A missing resource counts as a successful delete. */
export const act = async (
  io: BunnyIo,
  label: string,
  method: string,
  path: string,
  options: { body?: unknown; missingIsDone?: boolean } = {},
): Promise<Result<void>> => {
  const init = bunnyInit(
    method,
    options.body === undefined ? undefined : JSON.stringify(options.body),
  );
  const answer = await clientFor(io).send(
    path,
    init,
    label,
    options.missingIsDone ? { notFound: undefined } : undefined,
  );
  return answer.ok ? okResult(undefined) : errorResult(answer.error.error);
};

const PullZoneIdSchema = v.pipe(integerAtLeast(1), v.brand("PullZoneId"));
export type PullZoneId = v.InferOutput<typeof PullZoneIdSchema>;

export const ScriptSchema = v.object({
  ...edgeScriptSchema.entries,
  DefaultHostname: nullableOr(v.string(), ""),
  LinkedPullZones: nullableOr(v.array(v.object({ Id: PullZoneIdSchema })), []),
});

export const scriptDetails = (
  script: v.InferOutput<typeof ScriptSchema>,
  label: string,
) => {
  const [pullZone] = script.LinkedPullZones;
  if (pullZone === undefined || script.DefaultHostname === "") {
    return errorResult(`${label} gave a script with no hostname or pull zone.`);
  }
  if (script.LinkedPullZones.length !== 1) {
    return errorResult(
      `${label} gave more than one linked pull zone. Select a script with exactly one linked pull zone.`,
    );
  }
  return okResult({
    defaultHostname: script.DefaultHostname,
    pullZoneId: pullZone.Id,
  });
};

export const getScript = async (io: BunnyIo, id: number) => {
  const script = await read(
    io,
    "Get script",
    "GET",
    `/compute/script/${id}`,
    ScriptSchema,
  );
  return script.ok ? scriptDetails(script.value, "Get script") : script;
};
