/**
 * A scoped Money-write failure for the live Stripe fault scenario.
 *
 * The ordinary deterministic helper writes through the test process's singleton
 * database connection; here the app runs in its own child process against its
 * own fresh file database, so the fault must be installed through a separate
 * libsql connection to that exact database. The trigger is persistent (a
 * temporary trigger would be connection-local and never reach the app server's
 * connection) and refuses every refund transfer leg, so only the scenario's
 * fresh ephemeral database is affected.
 */

import { type Client, createClient } from "@libsql/client";
import { log } from "./log.ts";

/** The E2E-specific trigger name, so it can never collide with app schema. */
export const REFUSE_REFUND_TRANSFERS_TRIGGER = "e2e_refuse_refund_transfers";

/** The databases this fault can be installed against. */
export interface FaultableDatabase {
  /** The exact libsql URL of the app server's fresh database. */
  dbUrl: string;
}

export interface InstalledFault {
  /** Drop the trigger and close the connection. Safe to call twice. */
  remove(): Promise<void>;
}

/** Which sealed-order storage table a provider writes to. */
export type SealedOrderCarrier = "checkout_bundles" | "sumup_checkouts";

/** One sealed-order row read directly from the ephemeral scenario database. */
export interface SealedOrderSnapshot {
  carrier: SealedOrderCarrier;
  ciphertext: string;
  key: string;
  sessionIndex: string | null;
}

/** Run one short-lived libsql operation and close the client afterwards. */
const withDbClient = async <T>(
  server: FaultableDatabase,
  work: (client: Client) => Promise<T>,
): Promise<T> => {
  const client: Client = createClient({ url: server.dbUrl });
  try {
    return await work(client);
  } finally {
    client.close();
  }
};

/** Run one SQL statement against the scenario's ephemeral database. */
const executeOnDb = (server: FaultableDatabase, query: string) =>
  withDbClient(server, (client) => client.execute(query));

/** Read the single sealed checkout row stored for the current scenario. */
export const snapshotSealedOrder = async (
  server: FaultableDatabase,
  carrier: SealedOrderCarrier,
): Promise<SealedOrderSnapshot> => {
  const query =
    carrier === "checkout_bundles"
      ? "SELECT token_index AS key, sealed AS ciphertext, session_index AS sessionIndex FROM checkout_bundles"
      : "SELECT reference_index AS key, metadata AS ciphertext, NULL AS sessionIndex FROM sumup_checkouts";
  const result = await executeOnDb(server, query);
  const [row] = result.rows;
  if (row === undefined || result.rows.length !== 1) {
    throw new Error(
      `expected 1 sealed order row in ${carrier}, found ${result.rows.length}`,
    );
  }
  return {
    carrier,
    ciphertext: String(row.ciphertext),
    key: String(row.key),
    sessionIndex: row.sessionIndex === null ? null : String(row.sessionIndex),
  };
};

/** Delete every sealed checkout bundle row to simulate a lost/pruned order. */
export const deleteCheckoutBundles = async (
  server: FaultableDatabase,
): Promise<number> => {
  const removed = (await executeOnDb(server, "DELETE FROM checkout_bundles"))
    .rowsAffected;
  log(`  deleted ${removed} sealed checkout_bundles row(s)`);
  return removed;
};

/** Count unfinished Square link-expiry rows (anything not in `gone`). */
export const squareLinkEndsPendingCount = async (
  server: FaultableDatabase,
): Promise<number> => {
  const result = await executeOnDb(
    server,
    "SELECT COUNT(*) AS pending FROM square_link_ends WHERE state != 'gone'",
  );
  return Number(result.rows[0]!.pending);
};

/** Verify that no plaintext secret appears in a sealed ciphertext, and that
 * settlement replaced the pre-payment ciphertext with a shorter receipt. */
export const assertSealedReceiptResealed = (
  before: SealedOrderSnapshot,
  after: SealedOrderSnapshot,
  plaintextSecrets: readonly string[],
): void => {
  if (before.carrier !== after.carrier || before.key !== after.key) {
    throw new Error(
      `sealed order identity changed across settlement (${before.carrier}:${before.key} -> ${after.carrier}:${after.key})`,
    );
  }
  const leaked = plaintextSecrets.find(
    (secret) =>
      secret.length > 0 &&
      (before.ciphertext.includes(secret) || after.ciphertext.includes(secret)),
  );
  if (leaked !== undefined) {
    throw new Error(
      `plaintext value "${leaked}" leaked into ${after.carrier} ciphertext`,
    );
  }
  if (after.ciphertext === before.ciphertext) {
    throw new Error(
      `sealed order in ${after.carrier} was not resealed into a receipt after settlement`,
    );
  }
  if (after.ciphertext.length >= before.ciphertext.length) {
    throw new Error(
      `settled receipt in ${after.carrier} did not shrink (${before.ciphertext.length} -> ${after.ciphertext.length} chars)`,
    );
  }
};

/**
 * Make refund-ledger inserts fail at SQLite's real write boundary — the same
 * proven condition as the deterministic suite's refund-safety fault. Sales and
 * ordinary reads stay available, so the provider can return the money while
 * the application's atomic refund transfer group rolls back: exactly the
 * production failure the recovery journey exercises.
 */
export const refuseRefundTransfers = async (
  server: FaultableDatabase,
): Promise<InstalledFault> => {
  const client: Client = createClient({ url: server.dbUrl });
  await client.execute(`
    CREATE TRIGGER ${REFUSE_REFUND_TRANSFERS_TRIGGER}
    BEFORE INSERT ON transfers
    WHEN substr(NEW.kind, 1, 7) = 'refund_'
    BEGIN
      SELECT RAISE(ABORT, 'refund ledger unavailable in the live harness');
    END
  `);
  log(`  installed the refund-transfer refusal fault on ${server.dbUrl}`);
  let removed = false;
  return {
    remove: async (): Promise<void> => {
      if (removed) return;
      removed = true;
      try {
        await client.execute(
          `DROP TRIGGER IF EXISTS ${REFUSE_REFUND_TRANSFERS_TRIGGER}`,
        );
      } finally {
        client.close();
      }
      log("  removed the refund-transfer refusal fault");
    },
  };
};
