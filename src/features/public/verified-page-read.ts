import { getDb } from "#db/client.ts";
import type { StatementClient } from "#db/statement-client.ts";
import { ttlCache } from "#fp";
import { registerCacheReset } from "#shared/cache-registry.ts";
import { nowMs } from "#shared/now.ts";
import {
  openingRevisionOrNull,
  writeRequestField,
} from "#shared/request-context.ts";

type Verified<Value> = {
  client: StatementClient;
  revision: string;
  value: Value;
};

/** One read per public route can survive a request. The revision, not age,
 * decides freshness. Only the final check of a successful response can publish it. */
export const verifiedPageRead = <Key, Value>(
  capacity: number,
  read: (key: Key) => Promise<Value>,
) => {
  const cache = ttlCache<Key, Verified<Value>>(
    Number.POSITIVE_INFINITY,
    nowMs,
    capacity,
  );
  registerCacheReset(cache.invalidate);
  return async (key: Key): Promise<Value> => {
    const revision = openingRevisionOrNull();
    if (revision === null) return read(key);
    const client = getDb();
    const cached = cache.get(key);
    if (cached?.client === client && cached.revision === revision) {
      return cached.value;
    }
    const value = await read(key);
    writeRequestField("saveVerifiedPageRead", () =>
      cache.put(key, { client, revision, value }),
    );
    return value;
  };
};
