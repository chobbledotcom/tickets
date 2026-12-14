/**
 * Question-to-listing assignment HTML surfaces: assigning listings on the
 * question detail page (`POST /admin/questions/:id/listings`), deactivated
 * listing ordering/muted rendering, `assignAll` heading, and the listing
 * Questions tab (`GET/POST /admin/listing/:id/questions`) plus Overview summary.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { expectApiDeleteOk } from "#test/blackbox/api.ts";
import {
  ADMIN_QUESTIONS,
  API_QUESTIONS,
  addAnswerApi,
  createQuestionApi,
} from "#test/blackbox/questions-support.ts";
import {
  activityLogEntries,
  checkboxValues,
} from "#test/blackbox/record-pages.ts";
import { addListing, openShop } from "#test/blackbox/seed.ts";
import { followed, formToken } from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";

describeWithEnv("blackbox > listing questions", { db: true }, () => {
  it("manages listing assignments from the question page and the listing Questions tab", async () => {
    const { api, app } = await openShop();
    const csrfToken = await formToken(app);

    // Zero listings state on question detail page (kills allListings.length === 0 -> 1).
    const q1 = await createQuestionApi(api, {
      display_type: "radio",
      text: "Dietary needs?",
    });
    const q1Url = `${ADMIN_QUESTIONS}/${q1.id}`;
    expectIncludesAll((await app.get(q1Url)).html, [
      "Assign to Listings",
      "No listings yet.",
    ]);

    // Missing question listings POST returns 404.
    expect(
      (
        await app.postRaw(`${ADMIN_QUESTIONS}/999999/listings`, {
          assignAll: "on",
          csrfToken,
        })
      ).status,
    ).toBe(404);

    // One listing renders the assignment form; inactive listing sorts last and renders muted.
    const retired = await addListing(api, {
      active: false,
      max_attendees: 5,
      name: "Retired Gig",
    });
    const live = await addListing(api, { max_attendees: 5, name: "Live Gig" });
    const withListings = (await app.get(q1Url)).html;
    const livePos = withListings.indexOf(
      `<input name="listingIds" type="checkbox" value="${live.id}"`,
    );
    const retiredPos = withListings.indexOf(
      `<label class="muted"><input name="listingIds" type="checkbox" value="${retired.id}"`,
    );
    expect(livePos).toBeGreaterThan(-1);
    expect(retiredPos).toBeGreaterThan(livePos);

    // Assign 1 listing -> singular log with exact end boundary, checked box, success banner.
    const oneSent = await app.submit(
      q1Url,
      { listingIds: String(live.id) },
      `${q1Url}/listings`,
    );
    const onePage = await followed(app, oneSent);
    expectIncludesAll(onePage.html, ['class="success"', "Listings updated"]);
    expect(checkboxValues(onePage, "listingIds").checked).toEqual([
      String(live.id),
    ]);

    // Assign 0 listings -> unchecked box persisted and plural 0 log.
    const zeroSent = await app.submit(
      q1Url,
      { listingIds: null },
      `${q1Url}/listings`,
    );
    const zeroPage = await followed(app, zeroSent);
    expect(zeroPage.html).toContain("Listings updated");
    expect(checkboxValues(zeroPage, "listingIds").checked).toEqual([]);

    // Assign all -> "(all)" heading, toggle before listing checkboxes, all-listings log.
    const allSent = await app.submit(
      q1Url,
      { assignAll: "on" },
      `${q1Url}/listings`,
    );
    const allPage = await followed(app, allSent);
    const togglePos = allPage.html.indexOf(
      'checked name="assignAll" type="checkbox"',
    );
    const listingBoxPos = allPage.html.indexOf('name="listingIds"');
    expect(togglePos).toBeGreaterThan(-1);
    expect(listingBoxPos).toBeGreaterThan(togglePos);
    expectIncludesAll(allPage.html, [
      "Assign to all listings",
      "<legend>Linked listings (all):</legend>",
    ]);
    expect(allPage.html).not.toContain("Linked listings:");

    // Listing Questions tab: 0, 1, and 2+ answer pluralization, save, replace, clear, and Overview summary.
    await addAnswerApi(api, q1.id, "Vegetarian");
    await addAnswerApi(api, q1.id, "Vegan");
    const qSolo = await createQuestionApi(api, {
      display_type: "radio",
      text: "Plus one?",
    });
    await addAnswerApi(api, qSolo.id, "Yes");
    const qEmpty = await createQuestionApi(api, {
      display_type: "radio",
      text: "Empty options?",
    });

    const tabUrl = `/admin/listing/${live.id}/questions`;
    const tabHtml = (await app.get(tabUrl)).html;
    expectIncludesAll(tabHtml, [
      "Live Gig",
      'href="/admin/questions"',
      "Manage questions",
      "<small> (2 options: Vegetarian, Vegan)</small>",
      "<small> (1 option: Yes)</small>",
      "<small> (0 options)</small>",
    ]);
    expect(tabHtml).not.toContain("1 options");
    expect(tabHtml).not.toContain("[object Object]");
    expect(tabHtml).not.toContain('class="error"');

    // Save qSolo -> checked alongside assignAll q1, singular log, and listing Overview shows answer summary.
    const saveOne = await app.submit(tabUrl, { questionIds: String(qSolo.id) });
    const afterOne = await followed(app, saveOne);
    expect(afterOne.html).toContain("Questions updated");
    expect(checkboxValues(afterOne, "questionIds").checked).toEqual([
      String(q1.id),
      String(qSolo.id),
    ]);
    expectIncludesAll((await app.get(`/admin/listing/${live.id}`)).html, [
      "<dt>Plus one?</dt>",
      "Yes (0)",
    ]);

    // Replace with qEmpty, then clear to 0 -> assignAll q1 stays checked while direct links update.
    const replaceSent = await app.submit(tabUrl, {
      questionIds: String(qEmpty.id),
    });
    const afterReplace = await followed(app, replaceSent);
    expect(checkboxValues(afterReplace, "questionIds").checked).toEqual([
      String(q1.id),
      String(qEmpty.id),
    ]);

    const clearSent = await app.submit(tabUrl, { questionIds: null });
    const afterClear = await followed(app, clearSent);
    expect(afterClear.html).toContain("Questions updated");
    expect(checkboxValues(afterClear, "questionIds").checked).toEqual([
      String(q1.id),
    ]);

    const logs = await activityLogEntries(app);
    expect(logs).toContain("Question 'Dietary needs?' assigned to 1 listing");
    expect(logs).toContain("Question 'Dietary needs?' assigned to 0 listings");
    expect(logs).toContain(
      "Question 'Dietary needs?' assigned to all listings",
    );
    expect(logs.some((entry) => entry.includes("1 question)"))).toBe(true);
    expect(logs.some((entry) => entry.includes("0 questions)"))).toBe(true);

    // Empty listing Questions tab state when all questions are deleted.
    for (const [id, text] of [
      [q1.id, q1.text],
      [qSolo.id, qSolo.text],
      [qEmpty.id, qEmpty.text],
    ] as const) {
      await expectApiDeleteOk(api, `${API_QUESTIONS}/${id}`, text);
    }
    expect((await app.get(tabUrl)).html).toContain(
      'No questions created yet. <a href="/admin/questions">Create questions</a> first.',
    );
  });
});
