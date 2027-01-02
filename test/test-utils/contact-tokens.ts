import { executeBatch, queryOne } from "#db/client.ts";
import {
  type BookingSource,
  type BookingToken,
  decodeBookingTokens,
  orderActivityStatements,
} from "#db/contact-tokens.ts";
import { sql } from "#db/sql.ts";
import { withTestSession } from "#test-utils/session.ts";

/** Seed order activity through the same statements used by atomic booking. */
export const seedOrderActivity = async (
  email: unknown,
  phone: unknown,
  source: BookingSource,
  ticketTokens: string | string[],
): Promise<void> => {
  const tokens =
    typeof ticketTokens === "string" ? [ticketTokens] : ticketTokens;
  const statements = await Promise.all(
    tokens.map((token) => orderActivityStatements(email, phone, source, token)),
  );
  await executeBatch(statements.flat());
};

/** Read all stored order tokens for one contact. */
export const readBookingTokens = async (
  hash: string,
): Promise<BookingToken[]> => {
  const row = await queryOne<{ attendee_tokens_blob: string }>(
    sql`SELECT attendee_tokens_blob FROM contact_preferences WHERE contact_hash = ${hash}`,
  );
  return withTestSession(() =>
    decodeBookingTokens(row?.attendee_tokens_blob ?? null),
  );
};
