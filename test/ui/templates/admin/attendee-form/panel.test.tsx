import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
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

  it("renders the create form with its action, title, and section legends", () => {
    const html = render();
    expectIncludesAll(html, [
      'id="attendee-form"',
      '<form action="/admin/attendees/new"',
      "<h1>Add new customer</h1>",
      "<legend>Customer Details</legend>",
      "<legend>Listings</legend>",
    ]);
    assert(!html.includes("<legend>Dates</legend>"));
    assert(!html.includes("<legend>Custom Questions</legend>"));
  });

  it("pins the contact inputs with their ids, limits, and types", () => {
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

  it("keeps an empty contact field from picking up placeholder text", () => {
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

  it("gives the name field autofocus only when the form has no error", () => {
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

  it("labels the contact fields, the date fields, and their hints", () => {
    const html = render({ hasDailyListings: true });
    expectIncludesAll(html, [
      "<legend>Customer Details</legend>",
      "<legend>Dates</legend>",
      "Start date",
      "Length",
      "Phone",
      "Special Instructions",
      "Optional — the date only affects daily listings. A start date is required once you book a daily listing below.",
    ]);
  });

  it("renders the status select with the public default selected", () => {
    const html = render({ statuses: statuses() });
    expectIncludesAll(html, [
      "<legend>Customer Details</legend>",
      '<option selected value="4">Confirmed</option>',
      '<option value="9">Cancelled</option>',
    ]);
  });

  it("renders a hidden status input when one status or none is known", () => {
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

  it("shows the balance notice with its tone", () => {
    const html = render({
      balanceNotice: {
        message: "This customer is in a paid status but still owes £5.00.",
        tone: "warning",
      },
    });
    assertStringIncludes(
      html,
      '<output class="warning">This customer is in a paid status but still owes £5.00.</output>',
    );
  });

  it("hides the availability notice once a start date is known", () => {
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

  it("shows the dates section only for daily listings, with its hint", () => {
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

  it("labels day-count options with the resulting end date when dated", () => {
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

  it("labels day-count options as bare day counts without a start date", () => {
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

  it("selects the parsed day count", () => {
    const html = render({
      hasDailyListings: true,
      parsed: parsed({ dayCount: 2 }),
    });
    assertStringIncludes(html, '<option selected value="2">2 days</option>');
  });

  it("warns when daily timings disagree and reflects diverged drafts", () => {
    const html = render({ hasDailyListings: true, hasMixedTimings: true });
    assertStringIncludes(
      html,
      '<output class="warning">The saved bookings have different start dates or lengths. Leave Start date and Length unchanged above to keep those dates. Change either to apply the same dates to all daily listings.</output>',
    );
    const replacing = render({
      hasDailyListings: true,
      hasMixedTimings: true,
      mixedTimingsReplacing: true,
      parsed: parsed({ dayCount: null }),
    });
    assertStringIncludes(
      replacing,
      '<output class="warning">The saved bookings have different start dates or lengths. Saving these dates will apply them to all daily listings.</output>',
    );
  });

  it("renders the custom questions section with its legend", () => {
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

  it("lists the top warnings under the double-check heading", () => {
    const html = render({
      topWarnings: ["Daily listings have no start date."],
    });
    assertStringIncludes(
      html,
      '<output class="warning" role="alert"><strong>Please double-check:</strong><ul><li>Daily listings have no start date.</li></ul></output>',
    );
  });

  it("renders each error as a focusable alert", () => {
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

  it("wraps a date error in its own alert inside the dates section", () => {
    const html = render({
      dateError: "Start date is in the past.",
      hasDailyListings: true,
    });
    assertStringIncludes(
      html,
      '<div autofocus class="error" role="alert" tabindex="-1">Start date is in the past.</div>',
    );
  });

  it("renders no error alerts when the form is clean", () => {
    assert(
      !render({ hasDailyListings: true }).includes(
        '<div autofocus class="error" role="alert" tabindex="-1"></div>',
      ),
    );
  });

  it("carries the return URL as a hidden field", () => {
    const html = render({ returnUrl: "/admin/attendees" });
    assertStringIncludes(
      html,
      '<input name="returnUrl" type="hidden" value="/admin/attendees">',
    );
  });

  it("renders no payment or charge boxes on the create form", () => {
    const html = render();
    for (const gone of [
      "Payments already received",
      "Named charges or writeoffs",
      "paymentAmount",
      "adjustmentAmount",
      "adjustmentTaxable",
    ]) {
      expect(html).not.toContain(gone);
    }
  });

  it("renders no price box or running total in edit mode", () => {
    const html = render({
      attendee: { id: 42 } as AttendeeFormTemplateData["attendee"],
      mode: "edit",
      statuses: statuses(),
    });
    assert(!html.includes('name="price0"'));
    assert(!html.includes("data-attendee-total"));
  });

  it("posts an edit to the attendee's own route and relabels the button", () => {
    const html = render({
      attendee: { id: 42 } as AttendeeFormTemplateData["attendee"],
      mode: "edit",
      statuses: statuses(),
    });
    assertStringIncludes(html, '<form action="/admin/attendees/42"');
    assert(!html.includes("<h1>Add new customer</h1>"));
    assertStringIncludes(html, "Save Customer");
    assert(!html.includes("Create Customer"));
  });
});

describe("attendee form page shells", () => {
  beforeAll(setupAdminPageTest);

  it("the create page carries the new-attendee section and tab title", () => {
    const html = attendeeFormPage(data(), OWNER_SESSION);
    expectIncludesAll(html, [
      '<a class="active" href="/admin/attendees/new">',
      "<title>Add new customer</title>",
      "<h1>Add new customer</h1>",
    ]);
  });
});
