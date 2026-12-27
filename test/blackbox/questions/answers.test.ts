/**
 * Admin question answers HTML surface: add/delete answers, edit page (active
 * toggle, answer-only modifier filter & validation, editable timesSelected &
 * omit-preserves-value), booking drift notice, and running total recalculation.
 */

import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { MAX_INPUT_LENGTH } from "#shared/limits.ts";
import { checkAdminPage } from "#test/blackbox/admin-reads/shop.ts";
import { expectApiDeleteOk } from "#test/blackbox/api.ts";
import {
  ADMIN_QUESTIONS,
  API_QUESTIONS,
  createQuestionApi,
} from "#test/blackbox/questions/support.ts";
import { addedThrough, addListing, openShop } from "#test/blackbox/seed.ts";
import {
  activityLog,
  boxText,
  followed,
  formToken,
  redirectOf,
} from "#test/blackbox/settings.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { recordQueries } from "#test-utils/record-queries.ts";

describeWithEnv("blackbox > admin question answers", { db: true }, () => {
  it("runs HTML answer add, edit, modifier linking, drift recalculate, and delete", async () => {
    const { api, app } = await openShop();
    const csrfToken = await formToken(app);

    const question = await createQuestionApi(api, {
      display_type: "radio",
      text: "T-shirt size?",
    });
    const freeQuestion = await createQuestionApi(api, {
      display_type: "free_text",
      text: "Free notes?",
    });
    const detailUrl = `${ADMIN_QUESTIONS}/${question.id}`;

    // Add 3 answers via HTML form; validate blank, missing question, and free-text refusals.
    for (const text of ["Small", "Medium", "Large"]) {
      const sent = await app.submit(
        detailUrl,
        { text },
        `${detailUrl}/answers`,
      );
      expect(redirectOf(sent)).toContain(`${detailUrl}?`);
      expect((await followed(app, sent)).html).toContain("Answer added");
    }

    const blankAdd = await app.submit(
      detailUrl,
      { text: "" },
      `${detailUrl}/answers`,
    );
    expect((await followed(app, blankAdd)).html).toContain(
      "Answer text is required",
    );

    const blankMissing = await app.postRaw(
      `${ADMIN_QUESTIONS}/999999/answers`,
      { csrfToken, text: "" },
    );
    expect((await followed(app, blankMissing)).html).toContain(
      "Answer text is required",
    );
    expect(
      (
        await app.postRaw(`${ADMIN_QUESTIONS}/999999/answers`, {
          csrfToken,
          text: "Orphan",
        })
      ).status,
    ).toBe(404);

    const freeAdd = await app.postRaw(
      `${ADMIN_QUESTIONS}/${freeQuestion.id}/answers`,
      { csrfToken, text: "Ignored" },
    );
    expect((await followed(app, freeAdd)).html).toContain(
      "Free-text questions don't have answer options.",
    );
    expect(
      (await api.get(`${API_QUESTIONS}/${freeQuestion.id}`)).body,
    ).toMatchObject({ question: { answers: [] } });

    const tooLongAdd = await app.postRaw(`${detailUrl}/answers`, {
      csrfToken,
      text: "a".repeat(MAX_INPUT_LENGTH + 1),
    });
    expect((await followed(app, tooLongAdd)).html).toContain(
      `Answer text must be ${MAX_INPUT_LENGTH} characters or fewer`,
    );

    // Exact 250-char answer succeeds via HTML, then remove it via API to keep 3 clean rows.
    const cappedText = "d".repeat(MAX_INPUT_LENGTH);
    const cappedAdd = await app.postRaw(`${detailUrl}/answers`, {
      csrfToken,
      text: cappedText,
    });
    expect((await followed(app, cappedAdd)).html).toContain("Answer added");

    const seededAnswers = (
      (await api.get(`${API_QUESTIONS}/${question.id}`)).body as {
        question: {
          answers: { id: number; sort_order: number; text: string }[];
        };
      }
    ).question.answers;
    expect(seededAnswers.map((a) => [a.text, a.sort_order])).toEqual([
      ["Small", 0],
      ["Medium", 1],
      ["Large", 2],
      [cappedText, 3],
    ]);
    const [small, medium, large, capped] = [
      seededAnswers[0]!,
      seededAnswers[1]!,
      seededAnswers[2]!,
      seededAnswers[3]!,
    ];
    await expectApiDeleteOk(
      api,
      `${API_QUESTIONS}/${question.id}/answers/${capped.id}`,
      cappedText,
    );

    // Question detail answers table: links, counts, inline form, no delete link.
    const detailHtml = (await app.get(detailUrl)).html;
    expectIncludesAll(detailHtml, [
      `action="${detailUrl}/answers" autocomplete="off" method="POST" id="add-answer" class="inline"`,
      '<th class="col-quantity">Times selected</th>',
      '<th class="col-reorder"></th>',
      `<a href="${detailUrl}/answers/${small.id}/edit">Small</a>`,
      '<td class="col-quantity">0</td>',
    ]);
    expect(detailHtml).not.toContain(`/answers/${small.id}/delete`);

    // Seed two answer-trigger modifiers and one automatic modifier via HTML.
    const surchargeId = await addedThrough(app, "/admin/modifiers", () =>
      app.submit(
        "/admin/modifiers/new",
        { calcValue: "10", name: "Large surcharge", trigger: "answer" },
        "/admin/modifiers",
      ),
    );
    await addedThrough(app, "/admin/modifiers", () =>
      app.submit(
        "/admin/modifiers/new",
        { calcValue: "5", name: "Tiny discount", trigger: "answer" },
        "/admin/modifiers",
      ),
    );
    const autoModId = await addedThrough(app, "/admin/modifiers", () =>
      app.submit(
        "/admin/modifiers/new",
        { calcValue: "3", name: "Automatic fee", trigger: "automatic" },
        "/admin/modifiers",
      ),
    );

    // Edit page 404 for missing answer; GET renders active box, modifier filter, hint, totals, recalculate & delete links.
    expect((await app.get(`${detailUrl}/answers/999999/edit`)).status).toBe(
      404,
    );
    const editUrl = `${detailUrl}/answers/${large.id}/edit`;
    const editPage = await app.get(editUrl);
    expect(editPage.status).toBe(200);
    expectIncludesAll(editPage.html, [
      'class="active" href="/admin/settings"',
      `action="${editUrl}"`,
      "Answer for: T-shirt size?",
      'value="Large"',
      '<select id="modifier_id" name="modifierId">',
      '<option selected value="">',
      "Large surcharge",
      "Tiny discount",
      "Create one on the Modifiers page first.",
      '<input checked name="active" type="checkbox" value="on"> Active',
      'name="timesSelected"',
      `href="${detailUrl}/answers/${large.id}/recalculate"`,
      `<a class="danger" href="${detailUrl}/answers/${large.id}/delete">`,
    ]);
    expect(boxText(editPage.html, "timesSelected")).toBe("0");
    expect(editPage.html).not.toContain("Automatic fee");
    expect(editPage.html).not.toContain("expected-actual-notice");

    // Reject unknown, hex-encoded, and automatic modifier ids, plus blank text and negative total.
    for (const [fields, errorText] of [
      [{ modifierId: "9999", text: "Large" }, "Invalid modifier"],
      [
        { modifierId: `0x${surchargeId.toString(16)}`, text: "Large" },
        "Invalid modifier",
      ],
      [{ modifierId: String(autoModId), text: "Large" }, "Invalid modifier"],
      [{ modifierId: "", text: "" }, "Answer text is required"],
      [
        {
          modifierId: String(surchargeId),
          text: "Aborted",
          timesSelected: "-3",
        },
        "Times selected must be 0 or greater",
      ],
    ] as const) {
      const bad = await app.postRaw(editUrl, { ...fields, csrfToken });
      expect((await followed(app, bad)).html).toContain(errorText);
    }
    const afterRefusals = (await app.get(editUrl)).html;
    expect(boxText(afterRefusals, "text")).toBe("Large");
    expect(afterRefusals).toContain('<option selected value="">');
    expect(boxText(afterRefusals, "timesSelected")).toBe("0");
    expect(afterRefusals).toContain('<input checked name="active"');
    expect(await activityLog(app)).not.toContain(
      `updated in question ${question.id}`,
    );

    // Save all four fields in one statement.
    {
      const queries: string[] = [];
      using _trace = { [Symbol.dispose]: recordQueries(queries) };
      const linked = await app.postRaw(editUrl, {
        csrfToken,
        modifierId: String(surchargeId),
        text: "Extra large",
        timesSelected: "15",
      });
      expect(queries.join(" ").match(/\bUPDATE answers\b/g)).toHaveLength(1);
      expect(redirectOf(linked)).toContain(`${detailUrl}?`);
      expect((await followed(app, linked)).html).toContain("Answer updated");
    }
    const afterLink = await checkAdminPage(app)(
      editUrl,
      3,
      'value="Extra large"',
      `<option selected value="${surchargeId}">`,
      "Tiny discount",
      "expected-actual-notice",
    );
    expect(afterLink).not.toContain("Automatic fee");
    expect(boxText(afterLink, "timesSelected")).toBe("15");
    expect(afterLink).not.toContain('<input checked name="active"');
    expect((await app.get(detailUrl)).html).toContain(
      '<td class="col-quantity">15</td>',
    );

    const smallUrl = `${detailUrl}/answers/${small.id}/edit`;
    const sibling = (await app.get(smallUrl)).html;
    expectIncludesAll(sibling, [
      'value="Small"',
      '<option selected value="">',
      '<input checked name="active"',
    ]);
    expect(boxText(sibling, "timesSelected")).toBe("0");

    const renamed = await api.put(
      `${API_QUESTIONS}/${question.id}/answers/${large.id}`,
      { text: "XL" },
    );
    expect(renamed.status).toBe(200);
    const afterRename = (await app.get(editUrl)).html;
    expect(boxText(afterRename, "text")).toBe("XL");
    expect(afterRename).toContain(`<option selected value="${surchargeId}">`);
    expect(afterRename).not.toContain('<input checked name="active"');
    expect(boxText(afterRename, "timesSelected")).toBe("15");

    // Omitting timesSelected keeps stored 15; clearing modifierId unlinks; active: "on" re-activates.
    const cleared = await app.postRaw(editUrl, {
      active: "on",
      csrfToken,
      modifierId: "",
      text: "Extra large",
    });
    expect(redirectOf(cleared)).toContain(`${detailUrl}?`);
    expect((await followed(app, cleared)).html).toContain("Answer updated");
    const afterClearHtml = (await app.get(editUrl)).html;
    expectIncludesAll(afterClearHtml, [
      '<option selected value="">',
      '<input checked name="active" type="checkbox" value="on"> Active',
    ]);
    expect(boxText(afterClearHtml, "timesSelected")).toBe("15");

    // Book 1 attendee picking this answer, edit stored total to 8 -> drift notice + recalculate flow.
    const listing = await addListing(api, { max_attendees: 5, name: "Show" });
    expect(
      redirectOf(
        await app.submit(
          detailUrl,
          { listingIds: String(listing.id) },
          `${detailUrl}/listings`,
        ),
      ),
    ).toContain(`${detailUrl}?`);
    const booked = await api.post("/api/admin/attendees", {
      answers: [{ answerId: large.id, questionId: question.id }],
      email: "booker@example.com",
      lines: [{ listingId: listing.id, quantity: 1 }],
      name: "Booker",
    });
    expect(booked.status).toBe(201);

    const driftedSave = await app.postRaw(editUrl, {
      active: "on",
      csrfToken,
      modifierId: "",
      text: "Extra large",
      timesSelected: "8",
    });
    expect((await followed(app, driftedSave)).html).toContain("Answer updated");
    expectIncludesAll((await app.get(editUrl)).html, [
      "expected-actual-notice",
      "<strong>1</strong>",
      "<strong>8</strong>",
    ]);

    const recalcUrl = `${detailUrl}/answers/${large.id}/recalculate`;
    expect(
      (await app.get(`${detailUrl}/answers/999999/recalculate`)).status,
    ).toBe(404);
    const recalcPage = await app.get(recalcUrl);
    expect(recalcPage.status).toBe(200);
    expectIncludesAll(recalcPage.html, [
      "<td>8</td>",
      "<td>1</td>",
      `action="${recalcUrl}"`,
    ]);

    const noSelection = await app.postRaw(recalcUrl, { csrfToken });
    expect(noSelection.status).toBe(400);
    expect(noSelection.html).toContain(
      "Choose at least one total to recalculate",
    );

    const recalculated = await app.postRaw(recalcUrl, {
      csrfToken,
      recalculateFields: "timesSelected",
    });
    expect(redirectOf(recalculated)).toContain(`${editUrl}?`);
    const afterRecalc = await followed(app, recalculated);
    expect(afterRecalc.html).toContain("Selection total recalculated");
    expect(boxText(afterRecalc.html, "timesSelected")).toBe("1");
    expect(afterRecalc.html).not.toContain("expected-actual-notice");

    // Delete answer: 404s, confirmation page, missing-confirm refusal, and confirmed deletion.
    expect((await app.get(`${detailUrl}/answers/999999/delete`)).status).toBe(
      404,
    );
    expect(
      (
        await app.postRaw(`${detailUrl}/answers/999999/delete`, {
          confirmIdentifier: "Anything",
          csrfToken,
        })
      ).status,
    ).toBe(404);

    const delUrl = `${detailUrl}/answers/${medium.id}/delete`;
    expectIncludesAll((await app.get(delUrl)).html, [
      "Delete answer",
      "Medium",
      "T-shirt size?",
      'name="confirmIdentifier"',
      `action="${delUrl}"`,
    ]);
    const missingConfirm = await app.postRaw(delUrl, { csrfToken });
    expect((await followed(app, missingConfirm)).html).toContain(
      "to confirm deletion",
    );

    const deleted = await app.submit(delUrl, { confirmIdentifier: "Medium" });
    expect((await followed(app, deleted)).html).toContain("Answer deleted");
    expect((await app.get(detailUrl)).html).not.toContain(">Medium<");

    const logHtml = await activityLog(app);
    expectIncludesAll(logHtml, [
      `Answer 'Extra large' updated in question ${question.id}`,
      `Answer 'Extra large' selection total recalculated in question ${question.id}`,
      `Answer 'Medium' deleted from question ${question.id}`,
    ]);
  });
});
