/** Bunny edge scripts and their secrets. */

import * as v from "valibot";
import { edgeScriptSchema } from "#shared/bunny-answers.ts";
import {
  type BunnyApiError,
  type BunnyApiResult,
  type BunnyClient,
  bunnyClient,
  bunnyGetJson,
  bunnyInit,
  bunnySend,
} from "#shared/bunny-api.ts";
import { apiFaultText, paramFault } from "#shared/param-faults.ts";
import type { Result } from "#shared/result.ts";

/** POST/PUT to /compute/script/{id}/{action} with a JSON body. */
const scriptAction = (
  scriptId: number | string,
  action: string,
  method: string,
  body: string,
  label: string,
  client: BunnyClient = bunnyClient,
): Promise<BunnyApiResult> =>
  bunnySend(
    `/compute/script/${encodeURIComponent(scriptId)}/${action}`,
    method,
    label,
    body,
    client,
  );

interface CreateEdgeScriptResult {
  defaultHostname: string;
  ok: true;
  pullZoneId: number;
  scriptId: number;
}

/** The create response's `DefaultHostname` is optional: a script without a
 * linked pull zone reports none, and the caller defaults it to empty. */
const CreateEdgeScriptResponseSchema = v.object({
  ...edgeScriptSchema.entries,
  DefaultHostname: v.optional(v.string()),
  Id: v.number(),
});

/** Send POST /compute/script to create a standalone edge script with a linked
 * pull zone, validating the response against `schema`. */
export const requestCreateEdgeScript = <T>(
  name: string,
  code: string,
  schema: v.GenericSchema<unknown, T>,
  label = "Create edge script",
  client: BunnyClient = bunnyClient,
): Promise<Result<T, BunnyApiError>> =>
  client.request(
    "/compute/script",
    bunnyInit(
      "POST",
      JSON.stringify({
        Code: code,
        CreateLinkedPullZone: true,
        Name: name,
        ScriptType: 1,
      }),
    ),
    schema,
    label,
  );

/**
 * Create a new Bunny edge script with the given name and code.
 * ScriptType 1 = standalone with CreateLinkedPullZone = true for a default hostname.
 */
export const createEdgeScriptImpl = async (
  name: string,
  code: string,
): Promise<CreateEdgeScriptResult | { ok: false; error: string }> => {
  const result = await requestCreateEdgeScript(
    name,
    code,
    CreateEdgeScriptResponseSchema,
  );
  if (!result.ok) return result.error;
  const { DefaultHostname, Id, LinkedPullZones } = result.value;
  const [linkedPullZone] = LinkedPullZones;
  if (linkedPullZone === undefined) {
    return {
      error: apiFaultText(
        paramFault(
          "unreadable",
          "Create edge script",
          "returned an invalid response",
        ),
      ),
      ok: false,
    };
  }
  return {
    defaultHostname: DefaultHostname ?? "",
    ok: true,
    pullZoneId: linkedPullZone.Id,
    scriptId: Id,
  };
};

/** Set a secret on a Bunny edge script. */
export const setEdgeScriptSecretImpl = (
  scriptId: number,
  name: string,
  value: string,
  client: BunnyClient = bunnyClient,
): Promise<BunnyApiResult> =>
  scriptAction(
    scriptId,
    "secrets",
    "PUT",
    JSON.stringify({ Name: name, Secret: value }),
    `Set secret ${name}`,
    client,
  );

/** A secret as reported by the Bunny API (name + metadata only — never the value). */
export const EdgeScriptSecretSchema = v.object({
  Name: v.string(),
});

export type EdgeScriptSecret = v.InferOutput<typeof EdgeScriptSecretSchema>;

const ListEdgeScriptSecretsResponseSchema = v.object({
  Secrets: v.nullable(v.array(EdgeScriptSecretSchema)),
});

type ListSecretsResult =
  | { ok: true; secrets: EdgeScriptSecret[] }
  | BunnyApiError;

/**
 * List the secrets currently set on a Bunny edge script. The API returns each
 * secret's name and metadata only — values are never exposed.
 */
export const listEdgeScriptSecretsImpl = async (
  scriptId: number | string,
  client: BunnyClient = bunnyClient,
): Promise<ListSecretsResult> => {
  const result = await bunnyGetJson(
    `/compute/script/${encodeURIComponent(scriptId)}/secrets`,
    ListEdgeScriptSecretsResponseSchema,
    "List secrets",
    client,
  );
  if (!result.ok) return result;
  return { ok: true, secrets: result.data.Secrets ?? [] };
};

/** Publish a Bunny edge script. */
export const publishEdgeScriptImpl = (
  scriptId: number,
): Promise<BunnyApiResult> =>
  scriptAction(scriptId, "publish", "POST", "{}", "Publish edge script");
