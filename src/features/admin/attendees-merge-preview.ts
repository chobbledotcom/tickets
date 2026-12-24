/** Admin attendee merge preview reads and panel. */

import type { ListingAttendeeRow } from "#db/attendee-types.ts";
import type { ExistingLine } from "#db/attendees/atomic-update.ts";
import { decryptPiiBlob } from "#db/attendees/pii.ts";
import { mergeBookingsByTokenPart } from "#db/attendees/queries.ts";
import { mergeCustomerPart } from "#db/attendees/tokens.ts";
import {
  combinePageParts,
  knownPart,
  type PagePart,
  projectPart,
} from "#db/fill-together.ts";
import { loadPaymentMoveSnapshot } from "#db/payment-admit-move.ts";
import { assignedQuestionsPart } from "#db/questions/queries.ts";
import { unique } from "#fp";
import { pickContactInfo } from "#shared/contact-info.ts";
import {
  buildAttendeeMergeDiff,
  mergeDiffFromParts,
  mergeDiffParts,
} from "#shared/merge/attendee-merge.ts";
import type { AttendeeMergeDiff } from "#shared/merge/attendee-merge-types.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import { AttendeeMergePanel } from "#templates/admin/attendees/merge-panel.tsx";
import type { Attendee, ContactInfo } from "#types";

export type MergeSourceLookup = ContactInfo &
  Pick<Attendee, "email_owed" | "email_pending" | "webhooks_pending"> & {
    id: number;
    lat: string;
    lng: string;
    ticket_token: string;
  };

export const mergeSourcePart = (
  token: string,
): PagePart<MergeSourceLookup | null> =>
  projectPart(mergeCustomerPart(token), async (row) => {
    if (!row) return null;
    const { pii_blob, ...customer } = row;
    const key = await requireRequestPrivateKey();
    const pii = await decryptPiiBlob(pii_blob, key);
    return { ...customer, ...pii, ticket_token: pii.ticket_token };
  });

const mergeDiffInput = (
  target: Attendee,
  source: MergeSourceLookup,
  targetBookings: ListingAttendeeRow[],
  sourceBookings: ListingAttendeeRow[],
) => ({
  sourceBookings,
  sourceId: source.id,
  sourcePii: pickContactInfo(source),
  targetBookings,
  targetId: target.id,
  targetPii: pickContactInfo(target),
});

const mergeAssignedQuestions = (
  targetBookings: ListingAttendeeRow[],
  sourceBookings: ListingAttendeeRow[],
) => {
  const ids = unique(
    [...targetBookings, ...sourceBookings].map((row) => row.listing_id),
  );
  return projectPart(
    assignedQuestionsPart(ids),
    (assigned) => assigned.questions,
  );
};

export const buildMergeDiffFor = (
  target: Attendee,
  source: MergeSourceLookup,
  {
    targetBookings,
    sourceBookings,
  }: {
    targetBookings: ListingAttendeeRow[];
    sourceBookings: ListingAttendeeRow[];
  },
): Promise<AttendeeMergeDiff> =>
  buildAttendeeMergeDiff(
    mergeDiffInput(target, source, targetBookings, sourceBookings),
    mergeAssignedQuestions(targetBookings, sourceBookings),
  );

const mergeSourceDataPart = (token: string) =>
  combinePageParts(
    {
      bookings: mergeBookingsByTokenPart(token),
      source: mergeSourcePart(token),
    },
    ({ bookings, source }) => ({ bookings, source }),
  );

export const mergePanelPart = (
  target: Attendee,
  existing: readonly ExistingLine[],
  token: string | null,
): PagePart<JSX.Element> => {
  if (!token) return knownPart(AttendeeMergePanel(target, null, null));
  return projectPart(mergeSourceDataPart(token), ({ bookings, source }) =>
    mergePreview(target, existing, token, source, bookings),
  );
};

const mergePreview = async (
  target: Attendee,
  existing: readonly ExistingLine[],
  token: string,
  source: MergeSourceLookup | null,
  sourceBookings: ListingAttendeeRow[],
) => {
  if (!source) {
    return AttendeeMergePanel(target, null, token, "Order token not found");
  }
  if (source.id === target.id) {
    return AttendeeMergePanel(
      target,
      null,
      token,
      "Cannot merge a customer with themselves",
    );
  }
  const panelSource = { ...source, ticket_token: source.ticket_token };
  const targetBookings = existing.map(({ booking }) => booking);
  const input = mergeDiffInput(target, source, targetBookings, sourceBookings);
  const diffParts = mergeDiffParts(
    input,
    mergeAssignedQuestions(targetBookings, sourceBookings),
  );
  const paymentMove = await loadPaymentMoveSnapshot(
    [target.id, source.id],
    Object.values(diffParts).flatMap((part) => part.reads),
  );
  const admission = paymentMove.admission.merge;
  if (admission.kind === "blocked") {
    return AttendeeMergePanel(target, panelSource, token, admission.reason);
  }
  const [bookingItems, questions, sourceAnswers, targetAnswers] =
    await Promise.all([
      diffParts.bookingItems.rows(),
      diffParts.questions.rows(),
      diffParts.sourceAnswers.rows(),
      diffParts.targetAnswers.rows(),
    ]);
  const diff = mergeDiffFromParts(input, {
    bookingItems,
    questions,
    sourceAnswers,
    targetAnswers,
  });
  return AttendeeMergePanel(target, panelSource, token, undefined, diff);
};
