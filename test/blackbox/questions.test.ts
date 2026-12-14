/**
 * Admin questions HTML surface: feature gate and auto-enable, list columns and
 * reorder, create/edit validation and display-type locks, listing assignment
 * from both the question page and the listing Questions tab, read-only views,
 * Actions tab, and multi-line delete confirmation.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MAX_TEXTAREA_LENGTH } from "#shared/limits.ts";
import {
  ADMIN_QUESTIONS,
  API_QUESTIONS,
  addAnswerApi,
  questionIdFrom,
} from "#test/blackbox/questions-support.ts";
import { expectOrder } from "#test/blackbox/record-pages.ts";
import { addListing, openApi } from "#test/blackbox/seed.ts";
import {
  activityLog,
  boxText,
  followed,
  formToken,
  loggedIn,
  redirectOf,
} from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";

const DISPLAY_TYPE_ERROR =
  "Display as must be radio buttons, a select box, or free text";

describeWithEnv("blackbox > admin questions", { db: true }, () => {
  it("runs HTML list, create with auto-enable, detail, edit, reorder, read-only, and delete", async () => {
    const app = await loggedIn();
    const api = await openApi(app);

    // Empty list before feature is turned on: guide link, no <h1>, no inline create form.
    const emptyList = await app.get(ADMIN_QUESTIONS);
    expect(emptyList.status).toBe(200);
    expectIncludesAll(emptyList.html, [
      "<p><em>No custom questions yet.</em></p>",
      '<a class="guide-link" href="/admin/guide#questions">',
      "<span>Checkout questions guide</span>",
    ]);
    expect(emptyList.html).not.toContain("<h1");
    expect(emptyList.html).not.toContain('<form action="/admin/questions"');

    // Invalid creates refuse with flash errors and keep the Questions feature OFF.
    const listingForGate = await addListing(api, {
      max_attendees: 5,
      name: "Spring Gig",
    });
    const listingTab = `/admin/listing/${listingForGate.id}/questions`;
    expect((await app.get(listingTab)).status).toBe(404);
    const csrfToken = await formToken(app);
    expect(
      (await app.postRaw(listingTab, { csrfToken, questionIds: "1" })).status,
    ).toBe(404);

    for (const [fields, message] of [
      [{ displayType: "radio", text: "" }, "Question text is required"],
      [{ displayType: "radio", text: "   " }, "Question text is required"],
      [{ displayType: null, text: "No type?" }, "Display as is required"],
      [{ displayType: "dropdown", text: "Bad type?" }, DISPLAY_TYPE_ERROR],
      [
        { displayType: "radio", text: "a".repeat(MAX_TEXTAREA_LENGTH + 1) },
        `Question text must be ${MAX_TEXTAREA_LENGTH} characters or fewer`,
      ],
    ] as const) {
      const refused = await app.submit(
        `${ADMIN_QUESTIONS}/new`,
        fields,
        ADMIN_QUESTIONS,
      );
      expect(redirectOf(refused)).toContain(`${ADMIN_QUESTIONS}/new?`);
      expect((await followed(app, refused)).html).toContain(message);
    }
    expect((await app.get(listingTab)).status).toBe(404);

    // Valid create omitting answerLevel auto-enables Questions, defaults to "booking", and lands on detail page.
    const firstSent = await app.submit(
      `${ADMIN_QUESTIONS}/new`,
      { answerLevel: null, displayType: "radio", text: "T-shirt size?" },
      ADMIN_QUESTIONS,
    );
    const firstId = questionIdFrom(redirectOf(firstSent));
    const firstUrl = `${ADMIN_QUESTIONS}/${firstId}`;
    const firstDetail = await followed(app, firstSent);
    expectIncludesAll(firstDetail.html, [
      "Question created",
      "T-shirt size?",
      `action="${firstUrl}/edit"`,
      '<input name="answerLevel" type="hidden" value="booking">',
      '<select name="displayType"><option selected value="radio">Radio buttons</option><option value="select">Select box</option></select>',
      "No answers yet",
      "<h2>Assign to Listings</h2>",
      `<form action="${firstUrl}/listings" autocomplete="off" method="POST" id="question-listings">`,
      "<legend>Linked listings:</legend>",
      "Spring Gig",
    ]);
    expect((await app.get(listingTab)).status).toBe(200);

    // Exact textarea cap create via HTML persists displayType="select", and empty answerLevel defaults to "booking".
    const cappedSent = await app.submit(
      `${ADMIN_QUESTIONS}/new`,
      {
        answerLevel: "",
        displayType: "select",
        text: "z".repeat(MAX_TEXTAREA_LENGTH),
      },
      ADMIN_QUESTIONS,
    );
    const cappedId = questionIdFrom(redirectOf(cappedSent));
    const cappedDetail = await followed(app, cappedSent);
    expectIncludesAll(cappedDetail.html, [
      "Question created",
      '<input name="answerLevel" type="hidden" value="booking">',
      '<option selected value="select">',
    ]);
    // Clean up capped question so later list assertions stay concise.
    const capDel = await app.submit(`${ADMIN_QUESTIONS}/${cappedId}/delete`, {
      confirmIdentifier: "z".repeat(MAX_TEXTAREA_LENGTH),
    });
    expect((await followed(app, capDel)).html).toContain("Question deleted");
    expect((await app.get(`${ADMIN_QUESTIONS}/${cappedId}`)).status).toBe(404);

    // Second question (free_text) locks its type, renders prose note, and hides the answers section.
    const freeSent = await app.submit(
      `${ADMIN_QUESTIONS}/new`,
      { answerLevel: "booking", displayType: "free_text", text: "Notes?" },
      ADMIN_QUESTIONS,
    );
    const freeId = questionIdFrom(redirectOf(freeSent));
    const freeUrl = `${ADMIN_QUESTIONS}/${freeId}`;
    const freeDetail = await followed(app, freeSent);
    expectIncludesAll(freeDetail.html, [
      '<input name="answerLevel" type="hidden" value="booking">',
      '<input name="displayType" type="hidden" value="free_text"',
      '<div class="prose">',
      "Free-text questions collect a typed answer",
      "This question asks: One per order.",
    ]);
    expect(freeDetail.html).not.toContain("Radio buttons");
    expect(freeDetail.html).not.toContain('id="add-answer"');

    // Add answers and two more listings (1 assigned, 1 unassigned so assigned count 2 != total 3).
    await addAnswerApi(api, firstId, "Small");
    await addAnswerApi(api, firstId, "Large");
    const secondListing = await addListing(api, {
      max_attendees: 5,
      name: "Summer Gig",
    });
    await addListing(api, { max_attendees: 5, name: "Autumn Gig" });
    expect(
      redirectOf(
        await app.submit(
          firstUrl,
          { listingIds: [String(listingForGate.id), String(secondListing.id)] },
          `${firstUrl}/listings`,
        ),
      ),
    ).toContain(`${firstUrl}?`);
    expect(
      redirectOf(
        await app.submit(freeUrl, { assignAll: "on" }, `${freeUrl}/listings`),
      ),
    ).toContain(`${freeUrl}?`);

    const listPage = await app.get(ADMIN_QUESTIONS);
    expectIncludesAll(listPage.html, [
      'class="active" href="/admin/questions"',
      `href="${ADMIN_QUESTIONS}/new"`,
      `href="${firstUrl}"`,
      '<td class="col-quantity">2</td>',
      '<td class="col-quantity" title="Spring Gig, Summer Gig">2</td>',
      '<td class="col-quantity" title="All">3</td>',
      `${firstUrl}/move-after`,
      `${freeUrl}/move-before`,
    ]);
    expect(listPage.html).not.toContain(`${firstUrl}/move-before`);
    expect(listPage.html).not.toContain(`${freeUrl}/move-after`);
    expectOrder(listPage.html, ["T-shirt size?", "Notes?"]);

    const movedAfter = await app.postRaw(`${firstUrl}/move-after`, {
      anchor: String(freeId),
      csrfToken,
    });
    expect((await followed(app, movedAfter)).html).toContain("Question moved");
    expectOrder((await app.get(ADMIN_QUESTIONS)).html, [
      "Notes?",
      "T-shirt size?",
    ]);

    const movedBefore = await app.postRaw(`${firstUrl}/move-before`, {
      anchor: String(freeId),
      csrfToken,
    });
    expect(redirectOf(movedBefore)).toContain(`${ADMIN_QUESTIONS}?`);
    expectOrder((await app.get(ADMIN_QUESTIONS)).html, [
      "T-shirt size?",
      "Notes?",
    ]);

    // Stale anchor flashes error on the list page.
    const staleMove = await app.postRaw(`${firstUrl}/move-after`, {
      anchor: "999999",
      csrfToken,
    });
    expect((await followed(app, staleMove)).html).toContain(
      "That list changed since you opened it. Please try the move again.",
    );

    // Edit validation preserves submitted values (including empty text and empty displayType) alongside answers & listings.
    const emptyTextEdit = await app.submit(
      firstUrl,
      { displayType: "select", text: "" },
      `${firstUrl}/edit`,
    );
    expect(emptyTextEdit.status).toBe(400);
    expectIncludesAll(emptyTextEdit.html, [
      "Question text is required",
      "Small",
      "Assign to Listings",
      "Spring Gig",
    ]);
    expect(boxText(emptyTextEdit.html, "text")).toBe("");
    expect(emptyTextEdit.html).toMatch(/<option selected[^>]*value="select"/);
    expect(emptyTextEdit.html).not.toMatch(
      /<option selected[^>]*value="radio"/,
    );

    const emptyTypeEdit = await app.postRaw(`${firstUrl}/edit`, {
      csrfToken,
      displayType: "",
      text: "Typed with blank type",
    });
    expect(emptyTypeEdit.status).toBe(400);
    expect(emptyTypeEdit.html).toContain("Display as is required");
    expect(boxText(emptyTypeEdit.html, "text")).toBe("Typed with blank type");
    expect(emptyTypeEdit.html).not.toContain("<option selected");

    const badTypeEdit = await app.postRaw(`${firstUrl}/edit`, {
      csrfToken,
      displayType: "dropdown",
      text: "Typed but not saved",
    });
    expect(badTypeEdit.status).toBe(400);
    expect(badTypeEdit.html).toContain(DISPLAY_TYPE_ERROR);
    expect(boxText(badTypeEdit.html, "text")).toBe("Typed but not saved");
    expect(badTypeEdit.html).not.toContain(">T-shirt size?</textarea>");
    expect((await api.get(`${API_QUESTIONS}/${firstId}`)).body).toMatchObject({
      question: { display_type: "radio", text: "T-shirt size?" },
    });

    // Successful edit keeps order and enforces display-type locks in both directions.
    const renamed = await app.submit(
      firstUrl,
      { displayType: "select", text: "Shirt size?" },
      `${firstUrl}/edit`,
    );
    expect((await followed(app, renamed)).html).toContain("Question updated");
    expectOrder((await app.get(ADMIN_QUESTIONS)).html, [
      "Shirt size?",
      "Notes?",
    ]);

    const choiceLockSent = await app.postRaw(`${firstUrl}/edit`, {
      csrfToken,
      displayType: "free_text",
      text: "Shirt size locked?",
    });
    expect((await followed(app, choiceLockSent)).html).toContain(
      "Question updated",
    );
    expect((await api.get(`${API_QUESTIONS}/${firstId}`)).body).toMatchObject({
      question: { display_type: "select", text: "Shirt size locked?" },
    });

    const freeLockSent = await app.postRaw(`${freeUrl}/edit`, {
      csrfToken,
      displayType: "radio",
      text: "Notes updated",
    });
    expect((await followed(app, freeLockSent)).html).toContain(
      "Question updated",
    );
    expect((await api.get(`${API_QUESTIONS}/${freeId}`)).body).toMatchObject({
      question: { display_type: "free_text", text: "Notes updated" },
    });

    // Read-only mode hides write controls and answer edit links, filters unassigned listings, and renders "All".
    {
      using _ro = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
      const roList = await app.get(ADMIN_QUESTIONS);
      expectIncludesAll(roList.html, [
        "Shirt size locked?",
        `href="${firstUrl}"`,
      ]);
      expect(roList.html).not.toContain(`href="${ADMIN_QUESTIONS}/new"`);
      expect(roList.html).not.toContain(`${firstUrl}/move-`);

      const roChoice = await app.get(firstUrl);
      expectIncludesAll(roChoice.html, [
        "Small",
        "Large",
        "<p>Summer Gig, Spring Gig</p>",
      ]);
      expect(roChoice.html).not.toContain("Autumn Gig");
      expect(roChoice.html).not.toContain(`action="${firstUrl}/edit"`);
      expect(roChoice.html).not.toContain(`action="${firstUrl}/answers"`);
      expect(roChoice.html).not.toContain(`${firstUrl}/answers/`);
      expect(roChoice.html).not.toContain(`action="${firstUrl}/listings"`);
      expect(roChoice.html).not.toContain("/move-");
      expect(roChoice.html).not.toContain('<th class="col-reorder">');

      const roAll = await app.get(freeUrl);
      expect(roAll.html).toContain("<p>All</p>");
    }

    // Actions tab and multi-line question delete confirmation (flattened to "Line 1 / Line 2").
    const multiSent = await app.submit(
      `${ADMIN_QUESTIONS}/new`,
      { displayType: "radio", text: "Line 1\nLine 2" },
      ADMIN_QUESTIONS,
    );
    const multiId = questionIdFrom(redirectOf(multiSent));
    const multiUrl = `${ADMIN_QUESTIONS}/${multiId}`;
    expect((await app.get(multiUrl)).html).toContain("Line 1 / Line 2");

    const actionsPage = await app.get(`${multiUrl}/actions`);
    expectIncludesAll(actionsPage.html, [
      `href="${multiUrl}/delete"`,
      "Delete question",
    ]);

    const delPage = await app.get(`${multiUrl}/delete`);
    expectIncludesAll(delPage.html, [
      "Delete question",
      "Line 1 / Line 2",
      'name="confirmIdentifier"',
      `action="${multiUrl}/delete"`,
      'class="active" href="/admin/settings"',
      "all its answers",
      "customer responses",
    ]);
    const deleted = await app.submit(`${multiUrl}/delete`, {
      confirmIdentifier: "Line 1 / Line 2",
    });
    expect((await followed(app, deleted)).html).toContain("Question deleted");
    expect((await app.get(multiUrl)).status).toBe(404);

    const logHtml = await activityLog(app);
    expectIncludesAll(logHtml, [
      "Question 'T-shirt size?' created",
      "Question 'Shirt size?' updated",
      "Question 'Line 1\nLine 2' deleted",
    ]);
  });
});
