import { encrypt } from "#crypto/encryption.ts";
import type { BlindIndex, WrappedKey } from "#crypto/sealed.ts";
import { getDb, queryAll } from "#db/client.ts";
import { records } from "#db/record-table.ts";
import { tables } from "#db/select/tables.ts";
import { sql } from "#db/sql.ts";
import { userAgents } from "#db/user-agents.ts";
import { insertInto } from "#db/write.ts";
import { createSessionWithoutKey } from "#test-utils/role-sessions.ts";

export const addUserOwnedAccessRecords = async (
  userId: number,
  label: string,
): Promise<void> => {
  const agent = await records.logistics_agents.insert({
    name: `${label} agent`,
  });
  await userAgents.setIds(userId, [agent.id]);
  await createSessionWithoutKey(
    `${label}-session`,
    `${label}-csrf`,
    Date.now() + 60_000,
    userId,
  );
  await getDb().execute(
    insertInto(tables.api_keys, {
      created: "2026-07-19T00:00:00.000Z",
      keyIndex: `${label}-key-index` as BlindIndex,
      lastUsed: "",
      name: await encrypt(`${label} key`),
      userId: userId,
      wrappedDataKey: `${label}-wrapped-key` as WrappedKey,
    }),
  );
};

export const getUserOwnedRowSources = async (
  userId: number,
): Promise<string[]> =>
  (
    await queryAll<{ source: string }>(
      sql`SELECT 'api_keys' AS source FROM api_keys WHERE user_id = ${userId}
       UNION ALL SELECT 'sessions' FROM sessions WHERE user_id = ${userId}
       UNION ALL SELECT 'user_logistics_agents' FROM user_logistics_agents WHERE user_id = ${userId}
       UNION ALL SELECT 'users' FROM users WHERE id = ${userId}`,
    )
  ).map(({ source }) => source);
