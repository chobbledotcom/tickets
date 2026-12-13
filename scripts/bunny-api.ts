import * as v from "valibot";
import { formatBunnyError } from "#scripts/deploy-edge-lib.ts";
import type { FetchText } from "#scripts/fetch-text.ts";
import { edgeScriptSchema } from "#shared/bunny-answers.ts";
import { bunnyClientFor, bunnyInit } from "#shared/bunny-api.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

export type BunnyIo = { accessKey: string; fetchText: FetchText };

// The script fetch returns no headers. The Bunny client reads only status and text.
const NO_HEADERS = new Headers();
const ErrorBody = v.pipe(
  v.string(),
  v.parseJson(),
  v.object({ Message: v.pipe(v.string(), v.nonEmpty()) }),
);

export const clientFor = (io: BunnyIo) =>
  bunnyClientFor(io.accessKey, async (url, buildInit) => {
    const response = await io.fetchText(url, buildInit());
    if (response.ok) return { ...response, headers: NO_HEADERS };
    // An unexpected error body can contain zone secrets. Never log it.
    const error = v.safeParse(ErrorBody, response.text);
    return {
      ...response,
      headers: NO_HEADERS,
      text: error.success ? error.output.Message : "No Bunny error message.",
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
  const client = clientFor(io);
  const init = bunnyInit(
    method,
    options.body === undefined ? undefined : JSON.stringify(options.body),
  );
  if (options.missingIsDone === true) {
    const response = await client.raw(path, init);
    return response.ok || response.status === 404
      ? okResult(undefined)
      : errorResult(formatBunnyError(label, response));
  }
  const answer = await client.send(path, init, label);
  return answer.ok ? okResult(undefined) : errorResult(answer.error.error);
};

const PullZoneIdSchema = v.pipe(integerAtLeast(1), v.brand("PullZoneId"));

export const ScriptSchema = v.object({
  ...edgeScriptSchema.entries,
  LinkedPullZones: v.array(v.object({ Id: PullZoneIdSchema })),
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
