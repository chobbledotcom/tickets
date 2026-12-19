import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { settings } from "#db/settings.ts";
import {
  adminDuplicateListingPage,
  adminListingNewPage,
} from "#templates/admin/listings/form-pages.tsx";
import {
  editPanelHtml,
  registerListingTemplateHooks,
} from "#test/ui/templates/admin/listings/helpers.ts";
import { OWNER_SESSION } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll, inputNamed } from "#test-utils/assertions.ts";
import { testGroup, testListingWithCount } from "#test-utils/factories.ts";

/** The new-listing form opened from one picker card. */
const newPageFor = (templateId: string): string =>
  adminListingNewPage([], OWNER_SESSION, { templateId });

describe("adminListingNewPage Advanced section", () => {
  registerListingTemplateHooks();

  it("renders collapsed by default", () => {
    const html = adminListingNewPage([], OWNER_SESSION);
    assertStringIncludes(html, '<details class="listing-advanced">');
    assert(!html.includes('<details class="listing-advanced" open>'));
  });

  it("opens when re-rendered with an error", () => {
    const html = adminListingNewPage([], OWNER_SESSION, {
      error: "Something went wrong",
    });
    assertStringIncludes(html, '<details class="listing-advanced" open>');
  });
});

describe("adminListingNewPage", () => {
  registerListingTemplateHooks();

  it("renders create listing form fields", () => {
    const html = adminListingNewPage([], OWNER_SESSION);
    expectIncludesAll(html, [
      "Add Listing",
      'name="name"',
      'name="maxAttendees"',
      'name="bookNowText"',
      'name="thankYouUrl"',
      'name="unitPrice"',
      // The generic form uses the neutral item vocabulary.
      "Item price",
    ]);
  });

  it("renders breadcrumb back link", () => {
    const html = adminListingNewPage([], OWNER_SESSION);
    expectIncludesAll(html, ['href="/admin/"', "Listings"]);
  });

  it("places the video guide link beside the title", () => {
    const href =
      "https://assets.example.com/static/guides/abc/create-a-listing/index.html";
    const html = adminListingNewPage([], OWNER_SESSION, {
      guideVideoUrl: href,
    });

    expectIncludesAll(html, [
      'class="guide-video-heading"',
      "<h1>Add Listing</h1>",
      `href="${href}"`,
      "data-guide-video",
      'data-guide-title="Create a listing"',
      'title="Watch guide video"',
      'aria-label="Watch guide video"',
      'href="/icons.svg#video"',
    ]);
    assert(
      !adminListingNewPage([], OWNER_SESSION).includes("data-guide-video"),
    );
  });

  it("keeps the general guide title on the physical product video", () => {
    const html = adminListingNewPage([], OWNER_SESSION, {
      guideVideoUrl: "https://assets.example.com/guides/physical.mp4",
    });

    expectIncludesAll(html, [
      'data-guide-title="Create a listing"',
      'href="https://assets.example.com/guides/physical.mp4"',
    ]);
  });

  it("draws each count box at the value its column takes by default", () => {
    const html = adminListingNewPage([], OWNER_SESSION);
    for (const [name, value] of [
      ["durationDays", "1"],
      ["maximumDaysAfter", "90"],
      ["maxQuantity", "1"],
      ["minimumDaysBefore", "1"],
      ["minQuantity", "1"],
    ] as const) {
      expectIncludesAll(inputNamed(html, name), [
        `value="${value}"`,
        "required",
      ]);
    }
  });

  it("renders group checkboxes when groups exist", () => {
    const groups = [testGroup({ id: 2, name: "My Group" })];
    const html = adminListingNewPage(groups, OWNER_SESSION);
    expectIncludesAll(html, ['name="groupIds"', 'value="2"', "My Group"]);
  });

  it("renders error when provided", () => {
    const html = adminListingNewPage([], OWNER_SESSION, {
      error: "Something went wrong",
    });
    assertStringIncludes(html, "Something went wrong");
  });

  it("uses each template's vocabulary", () => {
    const cases = [
      {
        copy: [
          "Items &amp; Pricing",
          "Item price",
          "Max items per purchase",
          "Displayed to buyers on the listing page",
        ],
        templateId: "physical-product",
      },
      {
        copy: [
          "Tickets &amp; Pricing",
          "Ticket price",
          "Max tickets per purchase",
          "Displayed to customers on the ticket page",
        ],
        templateId: "one-off-event",
      },
      {
        copy: [
          "Donations &amp; Pricing",
          "Donation price",
          "Max donations per purchase",
          "Displayed to donors on the listing page",
        ],
        templateId: "donation",
      },
      {
        copy: [
          "Items &amp; Pricing",
          "Item price",
          "Max items per purchase",
          "Displayed to customers on the listing page",
        ],
        templateId: "hireable-item",
      },
      {
        copy: [
          "Subscriptions &amp; Pricing",
          "Subscription price",
          "Max subscriptions per purchase",
          "Displayed to subscribers on the listing page",
        ],
        templateId: "subscription",
      },
      { copy: ["Items &amp; Pricing", "Item price"], templateId: "custom" },
    ];

    for (const { copy, templateId } of cases) {
      const html = newPageFor(templateId);
      expectIncludesAll(html, copy);
      if (templateId === "physical-product") {
        assert(!html.includes("Tickets &amp; Pricing"));
      }
    }
  });

  it("uses the inferred vocabulary on a duplicate form", () => {
    const html = adminDuplicateListingPage(
      testListingWithCount({ purchaseOnly: true }),
      [],
      OWNER_SESSION,
    );

    expectIncludesAll(html, ["Items &amp; Pricing", "Item price"]);
  });

  it("uses the inferred vocabulary on an edit form", () => {
    const itemHtml = editPanelHtml(
      testListingWithCount({ purchaseOnly: true }),
    );
    expectIncludesAll(itemHtml, ["Items &amp; Pricing", "Item price"]);

    const ticketHtml = editPanelHtml(
      testListingWithCount({ listingType: "daily" }),
    );
    expectIncludesAll(ticketHtml, ["Tickets &amp; Pricing", "Ticket price"]);
  });

  const TEMPLATE_CLASSES = [
    "listing-form--templated",
    "listing-form--hide-type",
    "listing-form--hide-date",
    "listing-form--no-daily",
  ];
  const formClasses = (templateId: string): string[] => {
    const html = newPageFor(templateId);
    return TEMPLATE_CLASSES.filter((name) => html.includes(name));
  };

  it("gives each template's form the classes that hide what it pins", () => {
    const [templated, hideType, hideDate, noDaily] = TEMPLATE_CLASSES;
    expect({
      "hireable-item": formClasses("hireable-item"),
      "one-off-event": formClasses("one-off-event"),
      subscription: formClasses("subscription"),
      "weekly-event": formClasses("weekly-event"),
    }).toEqual({
      "hireable-item": [templated],
      "one-off-event": [templated, hideType, noDaily],
      subscription: [templated, hideType, hideDate, noDaily],
      "weekly-event": [templated, hideType],
    });
  });

  it("seeds the hireable-item contact fields with phone for delivery contact", () => {
    expectIncludesAll(newPageFor("hireable-item"), [
      'name="fields" value="email" checked',
      'name="fields" value="phone" checked',
      'name="fields" value="address" checked',
    ]);
  });

  const WEEK = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ];
  const tickedDays = (templateId: string): string[] => {
    const html = newPageFor(templateId);
    return WEEK.filter((day) =>
      html.includes(`name="bookableDays" value="${day}" checked`),
    );
  };

  it("seeds every weekday into the hireable-item and day-pass bookable_days", () => {
    expect(tickedDays("hireable-item")).toEqual(WEEK);
    expect(tickedDays("day-pass")).toEqual(WEEK);
  });

  it("seeds one weekday into the weekly-event bookable_days", () => {
    expect(tickedDays("weekly-event")).toEqual(["Monday"]);
  });

  it("seeds the donation with pay more ticked and no check-in", () => {
    expectIncludesAll(newPageFor("donation"), [
      'name="canPayMore" value="1" checked',
      'name="purchaseOnly" value="1" checked',
    ]);
  });

  it("preserves selected groups on error re-render", () => {
    const groups = [testGroup({ id: 3, name: "Group Three" })];
    const html = adminListingNewPage(groups, OWNER_SESSION, {
      selectedGroupIds: [3],
    });
    expectIncludesAll(html, ['value="3"', "checked"]);
  });

  it("carries custom sentinel through as template_id hidden input", () => {
    expectIncludesAll(newPageFor("custom"), [
      'name="templateId"',
      'value="custom"',
    ]);
  });

  it("carries the duplicatedFrom hidden input when the rejected create posted it", () => {
    const html = adminListingNewPage([], OWNER_SESSION, {
      values: { duplicatedFrom: "42" },
    });
    expectIncludesAll(html, ['name="duplicatedFrom" type="hidden" value="42"']);
  });

  it("does not render the duplicatedFrom input when not in submitted values", () => {
    const html = adminListingNewPage([], OWNER_SESSION, { values: {} });
    assert(!html.includes('name="duplicatedFrom"'));
  });

  it("keeps the use-defaults tick when the rejected create posted it", () => {
    settings.setForTest({ listing_defaults: '{"hidden":true}' });
    try {
      for (const templateId of [undefined, "day-pass"] as const) {
        const ticked = adminListingNewPage([], OWNER_SESSION, {
          ...(templateId === undefined ? {} : { templateId }),
          values: { useDefaults: "1" },
        });
        const unticked = adminListingNewPage([], OWNER_SESSION, {
          ...(templateId === undefined ? {} : { templateId }),
          values: {},
        });
        assertStringIncludes(inputNamed(ticked, "useDefaults"), "checked");
        assert(!inputNamed(unticked, "useDefaults").includes("checked"));
      }
    } finally {
      settings.clearTestOverride("listing_defaults");
    }
  });

  it("ticks use-defaults on a template-picked new listing while keeping template seeds", () => {
    settings.setForTest({ listing_defaults: '{"hidden":true}' });
    try {
      const html = adminListingNewPage([], OWNER_SESSION, {
        templateId: "day-pass",
      });
      assertStringIncludes(inputNamed(html, "useDefaults"), "checked");
      assert(!inputNamed(html, "hidden").includes("checked"));
    } finally {
      settings.clearTestOverride("listing_defaults");
    }
  });
});

describe("adminListingPage edit form pre-fills date and location", () => {
  registerListingTemplateHooks();

  it("empty date shows no pre-filled value in edit form", () => {
    const html = editPanelHtml(
      testListingWithCount({ attendeeCount: 0, date: "" }),
    );
    // The date field should render split date and time inputs
    expectIncludesAll(html, ['name="dateDate"', 'name="dateTime"']);
  });

  it("non-empty date shows formatted split values in edit form", () => {
    const html = editPanelHtml(
      testListingWithCount({
        attendeeCount: 0,
        date: "2026-06-15T14:00:00.000Z",
      }),
    );
    // Should contain split date and time values converted to Europe/London (BST = UTC+1)
    expectIncludesAll(html, ['value="2026-06-15"', 'value="15:00"']);
  });

  it("pre-fills location in edit form", () => {
    const html = editPanelHtml(
      testListingWithCount({ attendeeCount: 0, location: "Village Hall" }),
    );
    assertStringIncludes(html, 'value="Village Hall"');
  });
});

describe("adminListingEditPage max_price field", () => {
  registerListingTemplateHooks();

  // A can_pay_more listing rendered on the edit form for the given max_price.
  const maxPriceEditHtml = (maxPrice: number) =>
    editPanelHtml(
      testListingWithCount({
        attendeeCount: 0,
        canPayMore: true,
        maxPrice,
      }),
    );

  it("renders max_price field with value when set", () => {
    const html = maxPriceEditHtml(50000);
    expectIncludesAll(html, ['name="maxPrice"', 'value="500.00"']);
  });

  it("renders max_price field with 0.00 when zero", () => {
    const html = maxPriceEditHtml(0);
    expectIncludesAll(html, ['name="maxPrice"', 'value="0.00"']);
  });
});
