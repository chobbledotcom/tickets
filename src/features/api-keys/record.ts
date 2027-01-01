/**
 * The API-key record: the row a page lists and deletes, and the create command
 * that wraps the session's data key under the new key. Its read and delete are
 * scoped to the active request session's user.
 */

import { unwrapSessionDataKey } from "#crypto/keys.ts";
import { generateSecureToken } from "#crypto/utils.ts";
import { readPart } from "#db/fill-together.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { t } from "#i18n";
import {
  fieldsTooLongErrorOrNull,
  NAME_FIELD,
} from "#shared/rest/field-caps.ts";
import {
  defineRecord,
  type RecordShapeOf,
  type Refused,
  type Written,
} from "#shared/rest/record.ts";
import { ruledCommand } from "#shared/rest/record-command.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { requireRequestSession } from "#shared/session/context.ts";
import { requiredTrimmedText } from "#shared/validation/string.ts";
import {
  apiKeyDisplayPart,
  apiKeysForUserPart,
  createApiKey,
  deleteApiKey,
  findApiKeyForUser,
} from "./db.ts";

/** One API key as the page lists it. The secret is present only on a create
 * answer, where the page shows it once. */
export type ApiKeyDisplay = {
  created: string;
  id: number;
  lastUsed: string;
  name: string;
  secret?: string;
};

export type ApiKeyInput = { name: string };

/** The key one request can read: its id and the session's user. */
const apiKeyForSession = (id: number) =>
  findApiKeyForUser(id, requireRequestSession().userId);

/** The one API-key rule: a name the page can accept. */
const apiKeyRule = (input: ApiKeyInput): Result<ApiKeyInput> => {
  const name = requiredTrimmedText(input.name, t("error.name_required"));
  if (!name.ok) return name;
  const tooLong = fieldsTooLongErrorOrNull([NAME_FIELD], { name: name.value });
  return tooLong === null
    ? okResult({ name: name.value })
    : errorResult(tooLong);
};

const createApiKeyCommand = async (
  input: ApiKeyInput,
): Promise<Written<ApiKeyDisplay & { secret: string }> | Refused> =>
  ruledCommand({
    input,
    rule: apiKeyRule,
    run: async (value) => {
      const session = requireRequestSession();
      const dataKey = await unwrapSessionDataKey(session);
      const created = await createApiKey(
        session.userId,
        value.name,
        dataKey,
        generateSecureToken,
      );
      const row = await runWithPrimaryReads(() =>
        readPart(apiKeyDisplayPart(created.id, session.userId)),
      );
      if (row === null) {
        throw new Error(`API key ${created.id} was created but not read back`);
      }
      return { kind: "written", row: { ...row, secret: created.apiKey } };
    },
    stored: null,
  });

export const apiKeyRecord = defineRecord<
  RecordShapeOf<ApiKeyDisplay, ApiKeyInput>
>()({
  activityName: "API key",
  allPart: () => apiKeysForUserPart(requireRequestSession().userId),
  logName: (input) => input.name,
  nameLabel: "api_keys.name_label",
  nameOf: (key) => key.name,
  onePart: (id) => apiKeyDisplayPart(id, requireRequestSession().userId),
  rule: apiKeyRule,
  surface: { deleteDestination: "apiKeyDelete", list: "apiKeys" },
  write: {
    create: createApiKeyCommand,
    remove: async (id) => {
      const key = await apiKeyForSession(id);
      if (key === null) return { kind: "not-found" };
      return (await deleteApiKey(id, requireRequestSession().userId))
        ? { kind: "deleted" }
        : { kind: "not-found" };
    },
    update: async (id) =>
      (await apiKeyForSession(id)) === null
        ? { kind: "not-found" }
        : { kind: "refused", message: "An API key cannot be renamed" },
  },
});
