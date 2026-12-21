import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { getAttendeeOrNull } from "#db/attendees/queries.ts";
import { updateAttendeePII } from "#db/attendees/update.ts";
import { execute, requireOne } from "#db/client.ts";
import { getRefundPaymentReferencesForAttendee } from "#db/payment-references.ts";
import { sql } from "#db/sql.ts";
import type { RefundCandidate } from "#routes/admin/refunds/candidates.ts";
import { processRefundBatch } from "#routes/admin/refunds/provider.ts";
import { getTestPrivateKey } from "#test-utils/crypto.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { setupErrorSpy } from "#test-utils/error-spy.ts";
import { requireCompleteRefundReferences } from "#test-utils/payment-references.ts";
import { checkPaymentSeam } from "#test-utils/payment-seam.ts";
import {
  bookedWithPayment,
  finalizeProcessedPayment,
  taggedPaymentReference,
} from "#test-utils/processed-payments.ts";
import type { Attendee } from "#types";

const withStoredRevision = async (
  attendee: Pick<Attendee, "id" | "payment_id">,
): Promise<RefundCandidate> => ({
  attendee: {
    ...attendee,
    pii_blob: (
      await requireOne<{ pii_blob: Attendee["pii_blob"] }>(
        sql`SELECT pii_blob FROM attendees WHERE id = ${attendee.id}`,
      )
    ).pii_blob,
  } as Attendee,
  references: requireCompleteRefundReferences(
    await getRefundPaymentReferencesForAttendee(
      { currentPaymentId: attendee.payment_id, id: attendee.id },
      await getTestPrivateKey(),
    ),
  ),
});

/** The paid attendee and the refund candidate built from its stored rows. */
type LoadedCandidate = { attendeeId: number; candidate: RefundCandidate };

/** Book a paid attendee and build the refund candidate from the rows as stored,
 *  before a test changes them. */
const loadCandidate = async (
  sessionId: string,
  paymentIntentId: string,
): Promise<LoadedCandidate> => {
  const attendeeId = await bookedWithPayment(sessionId, paymentIntentId);
  return {
    attendeeId,
    candidate: await withStoredRevision({ id: attendeeId, payment_id: "" }),
  };
};

const resave = (attendee: Attendee, name = attendee.name): Promise<void> =>
  updateAttendeePII(attendee.id, {
    address: attendee.address,
    email: attendee.email,
    lat: attendee.lat,
    lng: attendee.lng,
    name,
    payment_id: attendee.payment_id,
    phone: attendee.phone,
    special_instructions: attendee.special_instructions,
    ticket_token: attendee.ticket_token,
  });

const expectRunStandsDown = async (
  candidate: RefundCandidate,
  listingId: number,
): Promise<void> => {
  let prepared = false;
  const result = await processRefundBatch([candidate], listingId, {
    prepare: () => {
      prepared = true;
      throw new Error("readiness must not start for a changed row set");
    },
  });
  expect(result).toMatchObject({
    counts: { failedCount: 1 },
    kind: "not_ready",
    message:
      "The attendee or payment set changed while this refund was starting. Try again.",
    status: 409,
  });
  expect(prepared).toBe(false);
};

/** Load the candidate from the stored rows under `sessionId` and
 *  `paymentIntentId`, change those rows through `changeRows`, then assert the
 *  run refuses because the loaded set no longer matches. */
const expectRefusedAfterChange = async (
  sessionId: string,
  paymentIntentId: string,
  changeRows: (loaded: LoadedCandidate) => Promise<void>,
): Promise<void> => {
  const loaded = await loadCandidate(sessionId, paymentIntentId);
  await changeRows(loaded);
  await expectRunStandsDown(loaded.candidate, 7);
};

describeWithEnv(
  "admin refund provider > the loaded payment set",
  { db: true, encryptionKey: true },
  () => {
    checkPaymentSeam();

    setupErrorSpy();

    /** Each case changes the stored payment rows after the candidate loaded, so
     *  the run must refuse. */
    const changedSetCases: [
      name: string,
      sessionId: string,
      paymentIntentId: string,
      change: (loaded: LoadedCandidate) => Promise<void>,
    ][] = [
      [
        "does not refund a payment row deleted after it was loaded",
        "sess_deleted_before_claim",
        "pi_deleted_before_claim",
        async () => {
          await execute(
            sql`DELETE FROM processed_payments WHERE payment_session_id = ${"sess_deleted_before_claim"}`,
          );
        },
      ],
      [
        "does not refund a payment row moved after it was loaded",
        "sess_moved_before_claim",
        "pi_moved_before_claim",
        async () => {
          const destinationId = await bookedWithPayment(
            "sess_move_destination",
            "pi_move_destination",
          );
          await execute(
            sql`UPDATE processed_payments SET attendee_id = ${destinationId} WHERE payment_session_id = ${"sess_moved_before_claim"}`,
          );
        },
      ],
      [
        "does not refund when a payment row is added after loading",
        "sess_original_before_claim",
        "pi_original_before_claim",
        async ({ attendeeId }) => {
          await finalizeProcessedPayment(
            "sess_added_before_claim",
            attendeeId,
            "tok-added",
            taggedPaymentReference("pi_added_before_claim"),
          );
        },
      ],
      [
        "does not refund when unindexed history appears after loading",
        "sess_indexed_before_history",
        "pi_indexed_before_history",
        async ({ attendeeId }) => {
          await finalizeProcessedPayment(
            "sess_unindexed_after_load",
            attendeeId,
            "tok-unindexed",
            taggedPaymentReference("pi_unindexed_after_load"),
          );
          await execute(
            sql`UPDATE processed_payments
                SET payment_reference_index = ''
              WHERE payment_session_id = ${"sess_unindexed_after_load"}`,
          );
        },
      ],
    ];

    for (const [name, sessionId, paymentIntentId, change] of changedSetCases) {
      it(name, async () => {
        await expectRefusedAfterChange(sessionId, paymentIntentId, change);
      });
    }

    it("does not refund after the attendee PII revision changes", async () => {
      const attendeeId = await bookedWithPayment(
        "sess_edited_before_claim",
        "pi_edited_before_claim",
      );
      const attendee = await getAttendeeOrNull(
        attendeeId,
        await getTestPrivateKey(),
      );
      if (attendee === null) throw new Error("the attendee was not loaded");
      const candidate = await withStoredRevision(attendee);
      await resave(attendee, "Edited Buyer");

      await expectRunStandsDown(candidate, 7);
    });
  },
);
