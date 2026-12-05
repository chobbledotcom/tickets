import { executeBatch, queryOne } from "#db/client.ts";
import {
  type BookingSource,
  type BookingToken,
  decodeRecentBookingTokens,
  orderActivityStatements,
} from "#db/contact-tokens.ts";
import { sql } from "#db/sql.ts";

/** Seed order activity through the same statements used by atomic booking. */
export const seedOrderActivity = async (
  email: unknown,
  phone: unknown,
  source: BookingSource,
  ticketToken: string,
): Promise<void> => {
  await executeBatch(
    await orderActivityStatements(email, phone, source, ticketToken),
  );
};

/** Read and decrypt the newest stored booking tokens for one contact hash. */
export const readRecentBookingTokens = async (
  hash: string,
  privateKey: CryptoKey,
  limit: number,
): Promise<BookingToken[]> => {
  const row = await queryOne<{ attendee_tokens_blob: string }>(
    sql`SELECT attendee_tokens_blob FROM contact_preferences WHERE contact_hash = ${hash}`,
  );
  return decodeRecentBookingTokens(
    row?.attendee_tokens_blob ?? null,
    privateKey,
    limit,
  );
};
