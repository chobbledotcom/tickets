import { execute, withTransaction } from "#db/client.ts";
import { type SqlStatement, sql, sqlLiteral, sqlName } from "#db/sql.ts";

/**
 * Run `body` with one database fault installed — a trigger that makes a
 * chosen write fail at SQLite's own boundary — then lift the fault. Real
 * faults at the storage layer, not stubs: the failing statement rolls back
 * exactly as a production write would.
 */
export const withDbFault = async <T>(
  createTrigger: SqlStatement,
  name: string,
  body: () => Promise<T>,
): Promise<T> => {
  await execute(createTrigger);
  try {
    return await body();
  } finally {
    await execute(sql`DROP TRIGGER IF EXISTS ${sqlName(name)}`);
  }
};

/** Start another operation while SQLite holds the write lock. */
export const startDuringWrite = async <T>(
  start: () => Promise<T>,
): Promise<T> => {
  const opened = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const writer = withTransaction(() => {
    opened.resolve();
    return release.promise;
  });
  await Promise.race([opened.promise, writer]);
  const started = (async () => {
    try {
      return start();
    } finally {
      release.resolve();
    }
  })();
  const [value] = await Promise.all([started, writer]);
  return value;
};

/** A fault that makes one chosen write refuse: the trigger `name`, placed on
 * `event`, raises `message`. The `when` clause narrows the write. */
const refusedWriteFault =
  (
    name: string,
    event: SqlStatement,
    message: string,
    when: SqlStatement = sql``,
  ) =>
  <T>(body: () => Promise<T>): Promise<T> =>
    withDbFault(
      sql`CREATE TRIGGER ${sqlName(name)}
      BEFORE ${event}
      ${when}
      BEGIN
        SELECT RAISE(ABORT, ${sqlLiteral(message)});
      END`,
      name,
      body,
    );

/** The authority retirement — the update that marks a completed refund's
 * local recording done — refuses, and every other write stays available. */
export const withAuthorityRetirementFault = refusedWriteFault(
  "test_authority_retirement_fault",
  sql`UPDATE ON payment_charges`,
  "authority retirement unavailable",
  sql`WHEN NEW.refund_local_state = 'recorded'`,
);

/** The write that records a session's terminal failure refuses, so a test
 * can die exactly between a refund going out and the answer landing. */
export const withSessionFailureFault = refusedWriteFault(
  "test_session_failure_fault",
  sql`UPDATE OF failure_data ON processed_payments`,
  "session failure write refused",
  sql`WHEN NEW.failure_data != ''`,
);

/** The once-only confirmation latch refuses, so the note and activity line
 * that ride its transaction never land on this run. */
export const withRefundConfirmationFault = refusedWriteFault(
  "test_refund_confirmation_fault",
  sql`INSERT ON refund_confirmations`,
  "refund confirmation unavailable",
);

/** The write that stores an external source link refuses, so a create that
 * rides a link write fails after its attendee row is in. */
export const withExternalLinkWriteFault = refusedWriteFault(
  "test_external_link_write_fault",
  sql`INSERT ON external_source_links`,
  "external link write refused",
);

/** Refuse a later booking line if the create gets past a full listing. */
export const withBookingLineWriteFault = (listingId: number) =>
  refusedWriteFault(
    "test_booking_line_write_fault",
    sql`INSERT ON listing_attendees`,
    "booking line write refused",
    sql`WHEN NEW.listing_id = ${sqlLiteral(listingId)}`,
  );

/** Refuse the range update after the listing row changes. */
export const withBookingRangeWriteFault = refusedWriteFault(
  "test_booking_range_write_fault",
  sql`UPDATE OF end_at ON listing_attendees`,
  "booking range write refused",
);

/** Let the sale through and refuse the payment in the same ledger event. */
export const withPaymentLegWriteFault = refusedWriteFault(
  "test_payment_leg_write_fault",
  sql`INSERT ON transfers`,
  "payment leg write refused",
  sql`WHEN NEW.kind = 'payment'`,
);

/** A duplicate booking hits a lock if it tries to record its own sale. */
export const withDuplicateSaleLocked = refusedWriteFault(
  "test_duplicate_sale_locked",
  sql`UPDATE OF ledger_event_group ON listing_attendees`,
  "database is locked",
  sql`WHEN EXISTS (SELECT 1 FROM external_source_links AS link
    WHERE link.link_type = 'attendee' AND link.link_id != NEW.attendee_id)`,
);

const EXTERNAL_LINK_CLAIMED = "test_external_link_claimed";

/** The write that stores an external source link is skipped, as if another
 * write had taken the id first: the guarded insert changes no row. The race
 * that reaches this refusal in production depends on timing, and this gives
 * the same answer on every run. */
export const withExternalLinkClaimedElsewhere = <T>(
  body: () => Promise<T>,
): Promise<T> =>
  withDbFault(
    sql`CREATE TRIGGER ${sqlName(EXTERNAL_LINK_CLAIMED)}
      BEFORE INSERT ON external_source_links
      BEGIN
        SELECT RAISE(IGNORE);
      END`,
    EXTERNAL_LINK_CLAIMED,
    body,
  );

const CONCURRENT_DOOR_DRAIN = "test_concurrent_door_drain";

/** One place at the named booking line checks in the moment a queued
 * delivery's pair is reserved — the write another door commits between
 * the scan's decision and its admission, inside the delivery's own
 * transaction. The admission then caps at what the line still owes. */
export const withConcurrentDoorDrain = <T>(
  attendeeId: number,
  listingId: number,
  body: () => Promise<T>,
): Promise<T> =>
  withDbFault(
    sql`CREATE TRIGGER ${sqlName(CONCURRENT_DOOR_DRAIN)}
      AFTER INSERT ON processed_scan_operations
      BEGIN
        UPDATE listing_attendees
        SET checked_in = checked_in + 1
        WHERE attendee_id = ${sqlLiteral(attendeeId)}
          AND listing_id = ${sqlLiteral(listingId)}
          AND checked_in < quantity;
      END`,
    CONCURRENT_DOOR_DRAIN,
    body,
  );

/** Point one attendee's booking at a listing that no longer resolves, so a
 * token scan of it finds the attendee but no listing to name for the line. */
export const orphanAttendeeBooking = async (token: string): Promise<void> => {
  const { getDb } = await import("#db/client.ts");
  const { hmacHash } = await import("#crypto/hashing.ts");
  // The hashed index first, so an early failure never touches the
  // foreign-key switch; the try/finally restores it whatever the update
  // does to a connection later suites share.
  const tokenIndex = await hmacHash(token);
  const db = getDb();
  await db.execute(sql`PRAGMA foreign_keys = OFF`);
  try {
    await db.execute(sql`UPDATE listing_attendees
            SET listing_id = 99999
            WHERE attendee_id = (
              SELECT id FROM attendees WHERE ticket_token_index = ${tokenIndex}
            )`);
  } finally {
    await db.execute(sql`PRAGMA foreign_keys = ON`);
  }
};

/** The write that adds one kind of row to the history of a stock item
 * refuses, so the change that rides its transaction never lands. */
export const withStockMovementFault = (kind: "move" | "status_change") =>
  refusedWriteFault(
    "test_stock_movement_fault",
    sql`INSERT ON stock_movements`,
    "stock movement write refused",
    sql`WHEN NEW.kind = ${sqlLiteral(kind)}`,
  );

/** A retired stock item returns to use while its delete runs: the removal of
 * a row of its history makes the item Available again. The delete of the
 * item then finds no retired row. */
export const withStockItemBackInUse = <T>(body: () => Promise<T>): Promise<T> =>
  withDbFault(
    sql`CREATE TRIGGER test_stock_item_back_in_use
      AFTER DELETE ON stock_movements
      BEGIN
        UPDATE stock_items SET status = 'available'
          WHERE id = OLD.stock_item_id;
      END`,
    "test_stock_item_back_in_use",
    body,
  );

/** A concurrent quantity drift lands right after an attendee's PII write starts,
 * so the guarded line update sees a stale row and aborts the whole edit batch. */
export const withConcurrentAttendeeLineDrift = <T>(
  attendeeId: number,
  body: () => Promise<T>,
): Promise<T> =>
  withDbFault(
    sql`CREATE TRIGGER test_concurrent_attendee_line_drift
      AFTER UPDATE ON attendees
      WHEN NEW.id = ${sqlLiteral(attendeeId)}
      BEGIN
        UPDATE listing_attendees SET quantity = quantity + 1
          WHERE attendee_id = NEW.id;
      END`,
    "test_concurrent_attendee_line_drift",
    body,
  );
