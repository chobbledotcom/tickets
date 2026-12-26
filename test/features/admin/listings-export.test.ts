import { assert, assertArrayIncludes, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { moveTickets } from "#db/attendees/update.ts";
import { getAllActivityLog } from "#test-utils/activity-log.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { saveAttendeeAnswers } from "#test-utils/attendees/helpers.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createDailyTestAttendee,
  createTestAttendeeDirect,
} from "#test-utils/db-helpers/attendees.ts";
import { createTestListing } from "#test-utils/db-helpers/listings.ts";
import {
  freeTextQuestionsOn,
  seedQuestion,
} from "#test-utils/db-helpers/question-seeds.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import { adminGet } from "#test-utils/session.ts";

describeWithEnv("the listing CSV export", { db: true }, () => {
  /** A listing with one checked-in (AliceIn) and one not (BobOut). */
  const setup = async () => {
    const listing = await createTestListing({
      maxAttendees: 100,
      name: "Gala",
      thankYouUrl: "https://example.com",
    });
    const { attendee: alice } = await createTestAttendeeDirect(
      listing.id,
      "AliceIn",
      "alice@example.com",
    );
    await createTestAttendeeDirect(listing.id, "BobOut", "bob@example.com");
    await moveTickets("admit", [
      { attendeeId: alice.id, count: 1, listingId: listing.id },
    ]);
    return listing;
  };

  it("?filter=in exports only checked-in attendees", async () => {
    const listing = await setup();
    const response = await adminGet(
      `/admin/listing/${listing.id}/export?filter=in`,
    );
    const csv = await response.text();
    assertStringIncludes(csv, "AliceIn");
    assert(!csv.includes("BobOut"));
  });

  it("?filter=out exports only checked-out attendees", async () => {
    const listing = await setup();
    const response = await adminGet(
      `/admin/listing/${listing.id}/export?filter=out`,
    );
    const csv = await response.text();
    assertStringIncludes(csv, "BobOut");
    assert(!csv.includes("AliceIn"));
  });

  it("no check-in filter exports everyone", async () => {
    const listing = await setup();
    const response = await adminGet(`/admin/listing/${listing.id}/export`);
    const csv = await response.text();
    expectIncludesAll(csv, ["AliceIn", "BobOut"]);
  });

  it("notes the export in the record of what was done", async () => {
    const listing = await setup();
    await adminGet(`/admin/listing/${listing.id}/export`);
    const entries = await getAllActivityLog(20);
    assertArrayIncludes(
      entries.map((entry) => entry.message),
      ["CSV exported for 'Gala'"],
    );
  });

  it("names the chosen day in the export's activity entry", async () => {
    const { listing } = await createDailyTestAttendee(
      "DayPerson",
      "dayperson@example.com",
      "2026-08-01",
      { name: "Day Export" },
    );
    await adminGet(`/admin/listing/${listing.id}/export?date=2026-08-01`);
    const entries = await getAllActivityLog(20);
    assertArrayIncludes(
      entries.map((entry) => entry.message),
      ["CSV exported for 'Day Export' (date: 2026-08-01)"],
    );
  });

  /** A listing with two attendees: Alice (a choice answer plus a free-text
   * answer) and Bob (no answers). Together they drive the answer-cell renderer
   * through every branch — choice + free-text, an unanswered free-text
   * question, a non-free-text question, and an attendee with no answers. */
  const setupFreeText = async () => {
    const listing = await createTestListing({
      maxAttendees: 100,
      name: "Gala",
    });
    const { attendee: alice } = await createTestAttendeeDirect(
      listing.id,
      "Alice",
      "alice@example.com",
    );
    await createTestAttendeeDirect(listing.id, "Bob", "bob@example.com");
    const [question] = await freeTextQuestionsOn(listing.id, [
      "Dietary needs?",
    ]);
    const {
      answers: [aisle],
    } = await seedQuestion({
      answers: ["Aisle"],
      listingIds: [listing.id],
      text: "Seat?",
    });
    await freeTextQuestionsOn(listing.id, ["Allergies?"]);
    await saveAttendeeAnswers(
      new Map([
        [
          alice.id,
          {
            answerIds: [aisle.id],
            textAnswers: [{ questionId: question.id, text: "Coeliac" }],
          },
        ],
      ]),
    );
    return listing;
  };

  it("includes the decrypted free-text answer in the CSV export", async () => {
    const listing = await setupFreeText();
    const response = await adminGet(`/admin/listing/${listing.id}/export`);
    const csv = await response.text();
    expectIncludesAll(csv, ["Dietary needs?", "Coeliac"]);
  });

  const measureExport = (listingId: number) => {
    const visit = async () => {
      const response = await adminGet(`/admin/listing/${listingId}/export`);
      expect(response.status).toBe(200);
      return response;
    };
    return measureWarmRequest(visit, visit);
  };

  it("exports answers and activity in three calls", async () => {
    const listing = await setupFreeText();
    const { calls, result } = await measureExport(listing.id);
    expect(calls).toBe(3);
    expect(await result.text()).toContain("Coeliac");
  });

  it("exports an empty listing in three calls and logs it", async () => {
    const listing = await createTestListing({ name: "Empty Export" });
    const { calls, result } = await measureExport(listing.id);
    expect(calls).toBe(3);
    expect(await result.text()).toContain("Email");
    const entries = await getAllActivityLog(20);
    assertArrayIncludes(
      entries.map((entry) => entry.message),
      ["CSV exported for 'Empty Export'"],
    );
  });

  it("shows the decrypted free-text answer on the roster tab", async () => {
    const listing = await setupFreeText();
    const response = await adminGet(`/admin/listing/${listing.id}/attendees`);
    const html = await response.text();
    assertStringIncludes(html, "Coeliac");
  });
});
