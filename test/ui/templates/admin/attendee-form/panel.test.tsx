import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it as test } from "@std/testing/bdd";
import type { AttendeeFormTemplateData } from "#templates/admin/attendee-form/types.ts";
import {
  AttendeeFormPanel,
  attendeeFormPage,
} from "#templates/admin/attendee-form.tsx";
import {
  OWNER_SESSION,
  setupAdminPageTest,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { attendeeFormLine } from "#test-utils/attendee-form-factories.ts";
import { data, parsed, question, statuses } from "./fixtures.ts";

const render = (overrides: Partial<AttendeeFormTemplateData> = {}): string =>
  String(AttendeeFormPanel({ data: data(overrides) }));

describe("attendee form panel", () => {
  beforeAll(setupAdminPageTest);

  test("renders the create form with its action, title, and section legends", () => {
    const html = render();
    expectIncludesAll(html, [
      'id="attendee-form"',
      '<form action="/admin/attendees/new"',
      "<h1>Add new attendee</h1>",
      "<legend>Attendee Details</legend>",
      "<legend>Listing Registrations</legend>",
    ]);
    assert(!html.includes("<legend>Dates</legend>"));
    assert(!html.includes("<legend>Custom Questions</legend>"));
  });

  test("pins the contact inputs with their ids, limits, and types", () => {
    const html = render({
      parsed: parsed({
        address: "1 Road",
        email: "ada@example.com",
        name: "Ada Byron",
        phone: "07946 123456",
        special_instructions: "Leave at the desk",
      }),
    });
    expectIncludesAll(html, [
      '<label for="name">Name<input autocomplete="off" autofocus id="name" maxlength="250" name="name" required type="text" value="Ada Byron"></label>',
      '<label for="email">Email<input autocomplete="off" id="email" maxlength="250" name="email" type="email" value="ada@example.com"></label>',
      '<label for="phone">Phone<input autocomplete="off" id="phone" maxlength="32" name="phone" pattern="[+\\d][\\d\\s\\-\\(\\)]{5,}" title="Phone number (digits, spaces, hyphens, parentheses, optional leading +)" type="text" value="07946 123456"></label>',
      '<label for="special_instructions">Special Instructions<textarea autocomplete="off" id="special_instructions" maxlength="250" name="specialInstructions" rows="3">',
      "1 Road</textarea>",
      "Leave at the desk</textarea>",
    ]);
  });

  test("keeps an empty contact field from picking up placeholder text", () => {
    const html = render();
    expectIncludesAll(html, [
      'id="email" maxlength="250" name="email" type="email" value="">',
      'id="phone" maxlength="32" name="phone" pattern="',
    ]);
    assert(!html.includes("mutated"));
    assertStringIncludes(
      html,
      'id="address" maxlength="250" name="address" rows="3">',
    );
  });

  test("gives the name field autofocus only when the form has no error", () => {
    const clean = render();
    assertStringIncludes(
      clean,
      '<input autocomplete="off" autofocus id="name" maxlength="250" name="name" required type="text" value="Test">',
    );

    // One error at a time: every error slot must suppress the autofocus on its
    // own, or a mutant that merges two slots with `and` would survive.
    const singleErrors = [
      { attendeeError: "The attendee no longer exists." },
      { dateError: "Start date is in the past." },
      { formError: "Some answers were missing." },
      { saveError: "The server refused the save." },
      {
        parsed: parsed({
          lines: [
            attendeeFormLine({ error: "Not enough places left on 5 June." }),
          ],
        }),
      },
    ] as Partial<AttendeeFormTemplateData>[];
    for (const single of singleErrors) {
      const withError = render(single);
      assertStringIncludes(
        withError,
        'id="name" maxlength="250" name="name" required',
      );
      assert(!withError.includes('autofocus id="name"'));
    }
  });

  test("labels the contact fields, the date fields, and their hints", () => {
    const html = render({ hasDailyListings: true });
    expectIncludesAll(html, [
      "<legend>Attendee Details</legend>",
      "<legend>Dates</legend>",
      "Start date",
      "Length",
      "Phone",
      "Special Instructions",
      "Optional — the date only affects daily listings. A start date is required once you book a daily listing below.",
    ]);
  });

  test("renders the status select with the public default selected", () => {
    const html = render({ statuses: statuses() });
    expectIncludesAll(html, [
      "<legend>Attendee Details</legend>",
      '<option selected value="4">Confirmed</option>',
      '<option value="9">Cancelled</option>',
    ]);
  });

  test("renders a hidden status input when one status or none is known", () => {
    const html = render({
      parsed: parsed({ statusId: 4 }),
      statuses: [],
    });
    assertStringIncludes(
      html,
      '<input name="statusId" type="hidden" value="4">',
    );

    const oneStatus = render({
      parsed: parsed({ statusId: 4 }),
      statuses: [statuses()[0]!],
    });
    assertStringIncludes(
      oneStatus,
      '<input name="statusId" type="hidden" value="4">',
    );
    assert(!oneStatus.includes('id="statusId"'));
  });

  test("shows the balance notice with its tone", () => {
    const html = render({
      balanceNotice: {
        message: "This attendee is in a paid status but still owes £5.00.",
        tone: "warning",
      },
    });
    assertStringIncludes(
      html,
      '<output class="warning">This attendee is in a paid status but still owes £5.00.</output>',
    );
  });

  test("hides the availability notice once a start date is known", () => {
    const bare = render({ hasDailyListings: true });
    assertStringIncludes(
      bare,
      "Availability is inaccurate until dates have been saved.",
    );
    assert(
      !bare.includes('<output class="warning" data-availability-notice hidden'),
    );

    const dated = render({
      hasDailyListings: true,
      parsed: parsed({ startDate: "2026-06-05" }),
    });
    assertStringIncludes(
      dated,
      '<output class="warning" data-availability-notice hidden>',
    );
  });

  test("shows the dates section only for daily listings, with its hint", () => {
    const html = render({ hasDailyListings: true });
    expectIncludesAll(html, [
      "<legend>Dates</legend>",
      'id="start_date"',
      '<input id="start_date" name="startDate" type="date" value="">',
    ]);

    const dated = render({
      hasDailyListings: true,
      parsed: parsed({ startDate: "2026-06-05" }),
    });
    assertStringIncludes(
      dated,
      '<input id="start_date" name="startDate" type="date" value="2026-06-05">',
    );
  });

  test("labels day-count options with the resulting end date when dated", () => {
    const html = render({
      hasDailyListings: true,
      parsed: parsed({ startDate: "2026-06-05" }),
    });
    expectIncludesAll(html, [
      '<option selected value="1">1 day: Friday 5 June 2026</option>',
      '<option value="2">2 days: Saturday 6 June 2026</option>',
      '<option value="90">90 days: Wednesday 2 September 2026</option>',
    ]);
  });

  test("labels day-count options as bare day counts without a start date", () => {
    const html = render({ hasDailyListings: true });
    expectIncludesAll(html, [
      '<option selected value="1">1 day</option>',
      '<option value="2">2 days</option>',
      '<option value="90">90 days</option>',
    ]);
    // The count is never 0: the select starts at one booked day.
    assert(!html.includes('<option value="0">'));
    assertStringIncludes(
      html,
      '<p class="small">Optional — the date only affects daily listings.',
    );
  });

  test("selects the parsed day count", () => {
    const html = render({
      hasDailyListings: true,
      parsed: parsed({ dayCount: 2 }),
    });
    assertStringIncludes(html, '<option selected value="2">2 days</option>');
  });

  test("warns when daily timings disagree", () => {
    const html = render({ hasDailyListings: true, hasMixedTimings: true });
    assertStringIncludes(
      html,
      '<output class="warning">These daily listings have different start dates or lengths. Change the date range above to apply it to all of them.</output>',
    );
  });

  test("renders the custom questions section with its legend", () => {
    const html = render({
      questions: [question()],
      selectedAnswerIds: [61],
    });
    expectIncludesAll(html, [
      "<legend>Custom Questions</legend>",
      "<legend>Meal preference</legend>",
      '<input checked name="question6" type="radio" value="61"> Vegan',
      '<input name="question6" type="radio" value="62"> Standard',
    ]);
  });

  test("lists the top warnings under the double-check heading", () => {
    const html = render({
      topWarnings: ["Daily listings have no start date."],
    });
    assertStringIncludes(
      html,
      '<output class="warning" role="alert"><strong>Please double-check:</strong><ul><li>Daily listings have no start date.</li></ul></output>',
    );
  });

  test("renders each error as a focusable alert", () => {
    const html = render({
      attendeeError: "The attendee no longer exists.",
      formError: "Some answers were missing.",
      saveError: "The server refused the save.",
    });
    expectIncludesAll(html, [
      '<div autofocus class="error" role="alert" tabindex="-1">The server refused the save.</div>',
      '<div autofocus class="error" role="alert" tabindex="-1">Some answers were missing.</div>',
      '<div autofocus class="error" role="alert" tabindex="-1">The attendee no longer exists.</div>',
    ]);
  });

  test("wraps a date error in its own alert inside the dates section", () => {
    const html = render({
      dateError: "Start date is in the past.",
      hasDailyListings: true,
    });
    assertStringIncludes(
      html,
      '<div autofocus class="error" role="alert" tabindex="-1">Start date is in the past.</div>',
    );
  });

  test("renders no error alerts when the form is clean", () => {
    assert(
      !render({ hasDailyListings: true }).includes(
        '<div autofocus class="error" role="alert" tabindex="-1"></div>',
      ),
    );
  });

  test("carries the return URL as a hidden field", () => {
    const html = render({ returnUrl: "/admin/attendees" });
    assertStringIncludes(
      html,
      '<input name="returnUrl" type="hidden" value="/admin/attendees">',
    );
  });

  test("renders the create-only money sections with their blank slots", () => {
    const html = render();
    expectIncludesAll(html, [
      "<legend>Payments already received</legend>",
      '<label for="payment_amount_0">Payment 1<input id="payment_amount_0" min="1" name="paymentAmount0" type="number" value=""></label>',
      'name="paymentAmount2"',
      "<legend>Named charges or writeoffs</legend>",
      '<input id="adjustment_description_0" maxlength="200" name="adjustmentDescription0" type="text" value="">',
      'name="adjustmentAmount2"',
    ]);
  });

  test("offers a tax box on each charge only when the site charges tax", () => {
    expect(render()).not.toContain("adjustmentTaxable");
    const html = render({ taxEnabled: true });
    expectIncludesAll(html, [
      '<input name="adjustmentTaxable0" type="checkbox" value="1">',
      "Add tax to charge 1",
      'name="adjustmentTaxable2"',
    ]);
  });

  test("keeps a ticked tax box even when the site charges no tax", () => {
    const html = render({
      parsed: parsed({
        adjustments: [
          { amount: "500", description: "Delivery", taxable: true },
          null,
          null,
        ],
      }),
    });
    expect(html).toContain(
      '<input checked name="adjustmentTaxable0" type="checkbox" value="1">',
    );
    expect(html).not.toContain("adjustmentTaxable1");
  });

  test("keeps submitted money values on a rejected save", () => {
    const html = render({
      parsed: parsed({
        adjustments: [{ amount: "-500", description: "Delivery" }, null, null],
        payments: ["2000", null, null],
      }),
    });
    expectIncludesAll(html, [
      '<input id="payment_amount_0" min="1" name="paymentAmount0" type="number" value="2000">',
      '<input id="adjustment_description_0" maxlength="200" name="adjustmentDescription0" type="text" value="Delivery">',
      '<input id="adjustment_amount_0" name="adjustmentAmount0" type="number" value="-500">',
    ]);
  });

  test("renders no money sections or price box in edit mode", () => {
    const html = render({
      attendee: { id: 42 } as AttendeeFormTemplateData["attendee"],
      mode: "edit",
      statuses: statuses(),
    });
    assert(!html.includes("Payments already received"));
    assert(!html.includes("Named charges or writeoffs"));
    assert(!html.includes('name="paymentAmount0"'));
    assert(!html.includes('name="price0"'));
  });

  test("posts an edit to the attendee's own route and relabels the button", () => {
    const html = render({
      attendee: { id: 42 } as AttendeeFormTemplateData["attendee"],
      mode: "edit",
      statuses: statuses(),
    });
    assertStringIncludes(html, '<form action="/admin/attendees/42"');
    assert(!html.includes("<h1>Add new attendee</h1>"));
    assertStringIncludes(html, "Save Attendee");
    assert(!html.includes("Create Attendee"));
  });
});

describe("attendee form page shells", () => {
  beforeAll(setupAdminPageTest);

  test("the create page carries the new-attendee section and tab title", () => {
    const html = attendeeFormPage(data(), OWNER_SESSION);
    expectIncludesAll(html, [
      '<a class="active" href="/admin/attendees/new">',
      "<title>Add new attendee</title>",
      "<h1>Add new attendee</h1>",
    ]);
  });
});
