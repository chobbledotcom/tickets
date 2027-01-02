/** A booking with two tickets and one question per ticket. Ticket zero stays
 * booked. Ticket one can leave the order and return with a different answer. */
import { pick } from "@std/collections/pick";
import { encrypt, encryptWithKey } from "#crypto/encryption.ts";
import { generateKeyPair } from "#crypto/hybrid.ts";
import { generateDataKey, wrapKeyWithToken } from "#crypto/keys.ts";
import { execute, executeBatch, queryAll, requireOne } from "#db/client.ts";
import { readPage } from "#db/fill-together.ts";
import {
  type BookedLineAnswer,
  openBookedLineAnswers,
  sealedLineAnswersPart,
} from "#db/questions/attendee-answers/at-booking.ts";
import {
  countHiddenLineAnswers,
  deleteHiddenLineAnswers,
} from "#db/questions/attendee-answers/hidden.ts";
import {
  internWriteStatements,
  type PreparedStringRow,
  prepareStringRows,
} from "#db/questions/strings.ts";
import { sql } from "#db/sql.ts";
import {
  installPublicKey,
  seedBooking,
} from "#scripts/verify-models/fixtures/db.ts";
import { requireValue } from "#shared/required-value.ts";
import { setCachedSession } from "#shared/session/context.ts";
import { withRequestContext } from "#test-utils/request-context.ts";
import { loadRawSetting } from "#test-utils/settings-load.ts";

const attendeeId = 1;
const lineId = 10;
const listingId = 100;
const questionId = 200;

type Answer = PreparedStringRow & { id: number };

export const seedTicketAnswers = async () => {
  const { privateKey, publicKey } = await generateKeyPair();
  await installPublicKey(publicKey);
  await seedBooking({ attendeeId, id: lineId, listingId, quantity: 2 });
  const question = await encrypt("Pupil name");
  const prepared = await prepareStringRows(["Amy", "Ben"]);
  await executeBatch([
    sql`INSERT INTO questions (id, text, display_type, assign_all, answer_level)
        VALUES (${questionId}, ${question}, 'free_text', 1, 'quantity')`,
    ...internWriteStatements(prepared),
  ]);
  const interned = async (text: string): Promise<Answer> => {
    const row = requireValue(
      prepared.find((entry) => entry.text === text),
      `Missing prepared answer for ${text}`,
    );
    const { id } = await requireOne<{ id: number }>(
      sql`SELECT id FROM strings WHERE text_index = ${row.textIndex}`,
    );
    return { ...row, id };
  };
  const amy = await interned("Amy");
  const ben = await interned("Ben");
  const currentRow = (unit: number, answer: Answer) =>
    sql`INSERT INTO attendee_answers (attendee_id, question_id, string_id, booking_row_id, unit_index)
        VALUES (${attendeeId}, ${questionId}, ${answer.id}, ${lineId}, ${unit})`;
  const originalRow = (unit: number, answer: Answer) =>
    sql`INSERT INTO answers_at_booking
          (attendee_id, question_id, question_text, free_text, free_text_index,
           booking_row_id, unit_index, listing_id, parent_listing_id,
           package_group_id, start_at, answer_level)
        VALUES (${attendeeId}, ${questionId}, ${question}, ${answer.encrypted}, ${answer.textIndex},
                ${lineId}, ${unit}, ${listingId}, 0, 0, NULL, 'quantity')`;
  await executeBatch([currentRow(0, ben), originalRow(0, ben)]);

  const setAnswers = (
    quantity: number,
    current: Answer | null,
    original: Answer | null,
  ) =>
    executeBatch([
      sql`UPDATE listing_attendees SET quantity = ${quantity} WHERE id = ${lineId}`,
      sql`DELETE FROM attendee_answers WHERE attendee_id = ${attendeeId} AND unit_index = 1`,
      sql`DELETE FROM answers_at_booking WHERE attendee_id = ${attendeeId} AND unit_index = 1`,
      ...(current === null ? [] : [currentRow(1, current)]),
      ...(original === null ? [] : [originalRow(1, original)]),
    ]);

  const dataKey = await generateDataKey();
  const wrappedPrivateKey = await encryptWithKey(privateKey, dataKey);
  await loadRawSetting("wrapped_private_key", wrappedPrivateKey);
  const token = "hidden-fixture-token";
  const wrappedDataKey = await wrapKeyWithToken(dataKey, token);
  const detail = (row: BookedLineAnswer) =>
    pick(row, ["answer", "answerAtBooking", "hidden", "stringId", "unit"]);
  const page = async () => {
    const { allRows, counts, hiddenRows } = await readPage({
      allRows: sealedLineAnswersPart(attendeeId, "all"),
      counts: countHiddenLineAnswers([attendeeId]),
      hiddenRows: sealedLineAnswersPart(attendeeId, "hidden"),
    });
    const [all, hidden] = await withRequestContext(() => {
      setCachedSession({
        adminLevel: "owner",
        token,
        userId: 1,
        wrappedDataKey,
      });
      return Promise.all([
        openBookedLineAnswers(allRows),
        openBookedLineAnswers(hiddenRows),
      ]);
    });
    return {
      booked: all.filter((row) => !row.hidden).map(detail),
      counts,
      hidden: hidden.map(detail),
    };
  };

  const confirm = (snapshot: Answer | null) =>
    deleteHiddenLineAnswers(attendeeId, [
      [lineId, questionId, 1, snapshot === null ? null : snapshot.id],
    ]);

  // Read both tables without the page filters. A missing answer on the page
  // does not establish that both stored copies are gone.
  const stored = () =>
    queryAll<{ source: string; unit: number; value: number | string }>(
      sql`SELECT 'current' AS source, unit_index AS unit, string_id AS value
          FROM attendee_answers WHERE attendee_id = ${attendeeId}
          UNION ALL
          SELECT 'original', unit_index, free_text_index
          FROM answers_at_booking WHERE attendee_id = ${attendeeId}
          ORDER BY unit, source`,
    );

  const failSecondDelete = () =>
    execute(sql`CREATE TRIGGER refuse_current_answer BEFORE DELETE ON attendee_answers
      WHEN NOT EXISTS (SELECT 1 FROM answers_at_booking
        WHERE booking_row_id = OLD.booking_row_id AND unit_index = OLD.unit_index)
      BEGIN SELECT RAISE(ABORT, 'current answer is locked'); END`);

  return { amy, ben, confirm, failSecondDelete, page, setAnswers, stored };
};
