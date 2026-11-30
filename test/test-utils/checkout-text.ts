import type { CheckoutTextAnswers } from "#shared/booking-intent.ts";
import type { SessionMetadata } from "#shared/payments.ts";
import {
  type AnswerLevel,
  addQuestion,
  fieldFor,
} from "#test/blackbox/discos.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import type { SeededListing } from "#test/blackbox/seed.ts";
import { signedMeta, singleItem } from "#test-utils/factories.ts";

/** The question and the typed answer of each level, as `bookWithTypedNotes`
 * adds and answers them. */
const TYPED_NOTES: Record<AnswerLevel, { question: string; text: string }> = {
  booking: { question: "Booking note", text: "Call my parent" },
  listing: { question: "Listing note", text: "Ask for Ava" },
  quantity: { question: "Ticket note", text: "Leave a blue badge" },
};

/** Book one place with a typed answer to a new question at each of `levels`.
 * Gives back the response and the typed text as the sealed order holds it. */
export const bookWithTypedNotes = async (
  owner: App,
  listing: SeededListing,
  levels: readonly AnswerLevel[] = ["booking"],
) => {
  const slot = {
    listingId: listing.id,
    packageGroupId: 0,
    parentListingId: 0,
    unit: 0,
  };
  const booking: CheckoutTextAnswers["booking"] = [];
  const lines: NonNullable<CheckoutTextAnswers["lines"]> = [];
  const fields: Record<string, string> = {};
  for (const level of levels) {
    const { question, text } = TYPED_NOTES[level];
    const questionId = await addQuestion(owner, question, level);
    if (level === "booking") {
      booking.push({ questionId, text });
      fields[`question${questionId}`] = text;
    } else {
      lines.push({ ...slot, questionId, text });
      fields[fieldFor(questionId, listing)] = text;
    }
  }
  const sent = await createApp(inProcess).submit(`/ticket/${listing.slug}`, {
    ...fields,
    email: "buyer@example.com",
    name: "Sealed Buyer",
    [`quantity${listing.id}`]: "1",
  });
  const texts: CheckoutTextAnswers =
    lines.length === 0 ? { booking } : { booking, lines };
  return { sent, texts };
};

/** The signed metadata of a checkout that the released build made: one
 * place at 1000, with `text_answer_ids` naming the free-text answer it
 * staged for `questionId`. */
export const releasedTextMeta = (
  listingId: number,
  questionId: number,
  buyer: { email: string; name: string },
): SessionMetadata =>
  signedMeta(
    {
      ...buyer,
      items: singleItem(listingId, 1, 1000),
      text_answer_ids: JSON.stringify({
        [String(listingId)]: [{ q: questionId, s: 1 }],
      }),
    },
    1000,
  );
