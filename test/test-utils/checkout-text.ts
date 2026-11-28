import { expect } from "@std/expect";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import type { SeededListing } from "#test/blackbox/seed.ts";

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
