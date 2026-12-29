/** One atomic attendee PII save. */

import type { AttendeePii } from "#db/attendee-types.ts";
import { tables } from "#db/select/tables.ts";
import { settingsRead } from "#db/settings/read.ts";
import type { SqlStatement } from "#db/sql.ts";
import { update } from "#db/write.ts";
import { buildPiiBlob, encryptPiiBlob } from "./pii.ts";

export const attendeePiiWriteStatements = async (
  attendeeId: number,
  pii: AttendeePii,
): Promise<SqlStatement[]> => {
  const encryptedPiiBlob = await encryptPiiBlob(
    buildPiiBlob(pii),
    settingsRead.publicKey,
  );
  return [
    update(tables.attendees, { piiBlob: encryptedPiiBlob }).where({
      id: attendeeId,
    }),
  ];
};
