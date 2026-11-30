import { expect } from "@std/expect";
import type { SessionMetadata } from "#shared/payments.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import type { SeededListing } from "#test/blackbox/seed.ts";
import { signedMeta, singleItem } from "#test-utils/factories.ts";

export const bookWithTypedNotes = async (
  owner: App,
  listing: SeededListing,
) => {
  const added = await owner.submit("/admin/questions", {
    displayType: "free_text",
    text: "Booking note",
  });
  const questionId = Number(
    added.location?.match(/\/admin\/questions\/(\d+)/)?.[1],
  );
  expect(questionId).toBeGreaterThan(0);
  const page = `/admin/questions/${questionId}`;
  await owner.submit(page, { assignAll: "on" }, `${page}/listings`);
  const text = "Call my parent";
  const sent = await createApp(inProcess).submit(`/ticket/${listing.slug}`, {
    email: "buyer@example.com",
    name: "Sealed Buyer",
    [`quantity${listing.id}`]: "1",
    [`question${questionId}`]: text,
  });
  return { sent, texts: { booking: [{ questionId, text }] } };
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
