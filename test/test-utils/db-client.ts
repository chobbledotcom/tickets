import {
  type Client,
  createClient,
  type InStatement,
  type TransactionMode,
} from "@libsql/client";
import { beginTransaction, wrapExecute } from "#db/libsql-call.ts";
import { proxyMembers } from "#shared/proxy-members.ts";
import { reclaimLeakedFdsNow } from "#test-utils/reclaim-fds.ts";

/** Speed settings every test database connection runs with. Nothing in a test
 * database has to survive a crash, so writes never wait for the disk: with
 * these settings a write costs about 0.02ms, without them about 4ms. */
const FAST_WRITE_SETTINGS =
  "PRAGMA journal_mode=MEMORY; PRAGMA synchronous=OFF;";

/** Whether this failure is SQLite's contended-write answer. Mirrors the shape
 * the production client retries on, but for a different job: here it picks
 * which failures warrant freeing abandoned connections first. */
const isWriteLockContention = (error: unknown): boolean =>
  error instanceof Error &&
  (error.message.includes("SQLITE_BUSY") ||
    error.message.toLowerCase().includes("database is locked"));

/**
 * Run one client call, freeing abandoned connections and reconnecting on lock
 * contention. libsql abandons each transaction connection and also leaves a
 * failed RETURNING statement open on the main connection, which blocks later
 * auto-commits until reconnected.
 */
const freeAbandonedConnectionsOnBusy = async <T>(
  client: Client,
  run: () => Promise<T>,
): Promise<T> => {
  try {
    return await run();
  } catch (error) {
    if (isWriteLockContention(error)) {
      reclaimLeakedFdsNow();
      await client.reconnect();
      await client.executeMultiple(FAST_WRITE_SETTINGS);
    }
    throw error;
  }
};

/**
 * Open a test database file with those speed settings, and keep them in place
 * for the life of the client.
 *
 * The settings belong to one *connection*, and libsql gives its connection away
 * whenever an interactive transaction starts (`withTransaction`), then opens a
 * fresh, plain one for every statement that follows. So a single transaction
 * used to leave the rest of the test file waiting on the disk for each write.
 * Setting the replacement connection up straight away keeps every later
 * statement fast.
 */
export const createTestDbClient = async (path: string): Promise<Client> => {
  const client = createClient({ url: `file:${path}` });
  await client.executeMultiple(FAST_WRITE_SETTINGS);
  return proxyMembers(client, {
    batch: (statements: InStatement[], mode?: TransactionMode) =>
      freeAbandonedConnectionsOnBusy(client, () =>
        client.batch(statements, mode),
      ),
    execute: wrapExecute(client, (_statement, run) =>
      freeAbandonedConnectionsOnBusy(client, run),
    ),
    transaction: async (mode?: TransactionMode) => {
      const transaction = await freeAbandonedConnectionsOnBusy(client, () =>
        beginTransaction(client, mode),
      );
      // The transaction now owns the old connection; set up the new one before
      // any other statement can land on it.
      await client.executeMultiple(FAST_WRITE_SETTINGS);
      return transaction;
    },
  });
};
