/** Bunny edge scripts and their secrets. */

import * as v from "valibot";
import { edgeScriptSchema } from "#shared/bunny-answers.ts";
import {
  type BunnyApiError,
  type BunnyApiResult,
  bunnyClient,
  bunnyGetJson,
  bunnyInit,
  bunnySend,
} from "#shared/bunny-api.ts";

/** POST/PUT to /compute/script/{id}/{action} with a JSON body. */
const scriptAction = (
  scriptId: number | string,
  action: string,
  method: string,
  body: string,
  label: string,
): Promise<BunnyApiResult> =>
  bunnySend(
    `/compute/script/${encodeURIComponent(scriptId)}/${action}`,
    method,
    label,
    body,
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

/**
 * Create a new Bunny edge script with the given name and code.
 * ScriptType 2 = standalone (no linked pull zone auto-created by default).
 * CreateLinkedPullZone = true to get a default hostname.
 */
export const createEdgeScriptImpl = async (
  name: string,
  code: string,
): Promise<CreateEdgeScriptResult | { ok: false; error: string }> => {
  const result = await bunnyClient.request(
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
    CreateEdgeScriptResponseSchema,
    "Create edge script",
  );
  if (!result.ok) return result.error;
  const { DefaultHostname, Id, LinkedPullZones } = result.value;
  const [linkedPullZone] = LinkedPullZones;
  if (linkedPullZone === undefined) {
    return {
      error: "Create edge script returned an invalid response",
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
): Promise<BunnyApiResult> =>
  scriptAction(
    scriptId,
    "secrets",
    "PUT",
    JSON.stringify({ Name: name, Secret: value }),
    `Set secret ${name}`,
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
): Promise<ListSecretsResult> => {
  const result = await bunnyGetJson(
    `/compute/script/${encodeURIComponent(scriptId)}/secrets`,
    ListEdgeScriptSecretsResponseSchema,
    "List secrets",
  );
  if (!result.ok) return result;
  return { ok: true, secrets: result.data.Secrets ?? [] };
};

/**
 * Publish a Bunny edge script.
 */
export const publishEdgeScriptImpl = (
  scriptId: number,
): Promise<BunnyApiResult> =>
  scriptAction(scriptId, "publish", "POST", "{}", "Publish edge script");
