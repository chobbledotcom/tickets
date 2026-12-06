import { assert, assertStringIncludes } from "@std/assert";
import { beforeAll, describe, it as test } from "@std/testing/bdd";
import { mergePageImageUrls } from "#db/image-urls.ts";
import type { ModifierLine } from "#routes/tickets/modifier-shares.ts";
import { formatCurrency, formatSignedCurrency } from "#shared/currency.ts";
import { ticketViewPage } from "#templates/tickets.tsx";
import { registerPublicTemplateHooks } from "#test/ui/templates/helpers.ts";
import { setupAdminPageTest } from "#test-utils/admin-page-test.ts";
import { expectExcludesAll } from "#test-utils/assertions/absent.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testTokenEntry } from "#test-utils/factories.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

describe("ticketViewPage ticket cards", () => {
  beforeAll(setupAdminPageTest);
  registerPublicTemplateHooks();

  const token = "AABB0011CCDDEEFF";

  /** Render the ticket-view page for a single purchase-only listing. */
  const purchaseOnlyViewHtml = () =>
    ticketViewPage([
      {
        entry: testTokenEntry({
          listing: { purchaseOnly: true },
        }),
        token,
      },
    ]);

  test("shows listing date when entry has non-empty listing date", () => {
    const cards = [
      {
        entry: testTokenEntry({
          listing: { date: "2026-06-15T14:00:00.000Z" },
        }),
        token,
      },
    ];
    const html = ticketViewPage(cards);
    assertStringIncludes(html, "Monday 15 June 2026 at 15:00 GMT+1");
  });

  test("does not show listing date when listing has empty date", () => {
    const cards = [
      {
        entry: testTokenEntry({ listing: { date: "" } }),
        token,
      },
    ];
    const html = ticketViewPage(cards);
    assert(!html.includes("ticket-card-date"));
  });

  test("shows a single booking date for a one-day daily booking", () => {
    const cards = [
      {
        entry: testTokenEntry({
          attendee: { date: "2026-06-15" },
          listing: {
            durationDays: 1,
            listingType: "daily",
          },
        }),
        token,
      },
    ];
    const html = ticketViewPage(cards);
    // Duration 1 → a single day, not a range.
    assertStringIncludes(html, "Date: Monday 15 June 2026");
    assert(!html.includes("15–"));
  });

  test("shows location when entry has non-empty location", () => {
    const cards = [
      {
        entry: testTokenEntry({ listing: { location: "Village Hall" } }),
        token,
      },
    ];
    const html = ticketViewPage(cards);
    assertStringIncludes(html, "Village Hall");
  });

  test("does not show location when listing has empty location", () => {
    const cards = [
      {
        entry: testTokenEntry({ listing: { location: "" } }),
        token,
      },
    ];
    const html = ticketViewPage(cards);
    assert(!html.includes("ticket-card-location"));
  });

  test("shows both listing date and location when both are present", () => {
    const cards = [
      {
        entry: testTokenEntry({
          listing: {
            date: "2026-06-15T14:00:00.000Z",
            location: "Town Centre",
          },
        }),
        token,
      },
    ];
    const html = ticketViewPage(cards);
    expectIncludesAll(html, [
      "Monday 15 June 2026 at 15:00 GMT+1",
      "Town Centre",
    ]);
  });

  test("shows each ticket as separate card with SVG endpoint reference", () => {
    const cards = [
      {
        entry: testTokenEntry({
          attendee: { id: 1 },
          listing: {
            date: "2026-06-15T14:00:00.000Z",
            id: 1,
          },
        }),
        token: "AABB0011CCDDEEF1",
      },
      {
        entry: testTokenEntry({
          attendee: { id: 2 },
          listing: { date: "", id: 2 },
        }),
        token: "AABB0011CCDDEEF2",
      },
    ];
    const html = ticketViewPage(cards);
    expectIncludesAll(html, [
      "/t/AABB0011CCDDEEF1/svg",
      "/t/AABB0011CCDDEEF2/svg",
      "2 items",
    ]);
  });

  test("hides QR code and token for purchase_only listings", () => {
    const html = purchaseOnlyViewHtml();
    expectExcludesAll(html, ["ticket-card-qr", "ticket-card-token", "/svg"]);
  });

  test("hides wallet links for purchase_only listings", () => {
    const cards = [
      {
        entry: testTokenEntry({ listing: { purchaseOnly: true } }),
        token,
      },
    ];
    const html = ticketViewPage(cards, true, true);
    expectExcludesAll(html, ["wallet-link", "Apple Wallet", "Google Wallet"]);
  });

  test("hides non-transferable notice for purchase_only listings", () => {
    const cards = [
      {
        entry: testTokenEntry({
          listing: {
            nonTransferable: true,
            purchaseOnly: true,
          },
        }),
        token,
      },
    ];
    const html = ticketViewPage(cards);
    assert(!html.includes("Non-transferable"));
  });

  test("shows Your Purchase heading for purchase_only listings", () => {
    const html = purchaseOnlyViewHtml();
    assertStringIncludes(html, "Your order");
    assert(!html.includes("Ticket"));
  });

  test("shows ticket count heading for mixed listings", () => {
    const cards = [
      {
        entry: testTokenEntry({
          attendee: { id: 1 },
          listing: { id: 1, purchaseOnly: true },
        }),
        token: "AABB0011CCDDEEF1",
      },
      {
        entry: testTokenEntry({
          attendee: { id: 2 },
          listing: { id: 2, purchaseOnly: false },
        }),
        token: "AABB0011CCDDEEF2",
      },
    ];
    const html = ticketViewPage(cards);
    assertStringIncludes(html, "2 items");
    assertStringIncludes(html, "Your order");
    assert(!html.includes("Your Purchase"));
  });

  /** The page for one ordinary ticket, built from whatever this test puts on
   * the booking, on the thing booked, and on the card itself. */
  const oneCardPage = (
    entry: Parameters<typeof testTokenEntry>[0],
    onTheCard: {
      attachmentUrl?: string;
      modifiers?: ModifierLine[];
      tax?: number;
    } = {},
  ): string =>
    ticketViewPage([{ entry: testTokenEntry(entry), token, ...onTheCard }]);

  test("shows the organiser's description of the thing booked", () => {
    const html = oneCardPage({ listing: { description: "A night of song" } });
    expectIncludesAll(html, ["ticket-card-description", "A night of song"]);
  });

  test("leaves the description out when the organiser wrote none", () => {
    assert(
      !oneCardPage({ listing: { description: "" } }).includes(
        "ticket-card-description",
      ),
    );
  });

  test("shows what was paid for a booking that cost money", () => {
    const html = oneCardPage({ attendee: { price_paid: "1500" } });
    expectIncludesAll(html, [
      "ticket-card-price",
      `Price: ${formatCurrency(1500)}`,
    ]);
  });

  test("says nothing about price for a free booking", () => {
    assert(
      !oneCardPage({ attendee: { price_paid: "0" } }).includes(
        "ticket-card-price",
      ),
    );
  });

  test("lists the modifiers that changed the price, then the total", () => {
    const html = oneCardPage(
      { attendee: { price_paid: "1500" } },
      {
        modifiers: [
          { amount: 200, name: "Service charge" },
          { amount: -500, name: "Early bird" },
        ],
      },
    );
    expectIncludesAll(html, [
      "ticket-card-modifiers",
      `Service charge <span class="ticket-card-modifier-amount">${formatSignedCurrency(200)}</span>`,
      `Early bird <span class="ticket-card-modifier-amount">${formatSignedCurrency(-500)}</span>`,
      `ticket-card-total"><strong>Total:</strong> ${formatCurrency(1200)}`,
    ]);
  });

  test("shows the modifier total when a free ticket carries a charge", () => {
    const html = oneCardPage(
      { attendee: { price_paid: "0" } },
      { modifiers: [{ amount: 500, name: "Service charge" }] },
    );
    assert(!html.includes("ticket-card-price"));
    assertStringIncludes(
      html,
      `ticket-card-total"><strong>Total:</strong> ${formatCurrency(500)}`,
    );
  });

  type AdjustedCard = [
    name: string,
    pricePaid: string,
    onTheCard: { modifiers?: ModifierLine[]; tax?: number },
    shown: string[],
  ];
  const adjustedCards: AdjustedCard[] = [
    [
      "shows the added tax and the total that holds it",
      "107500",
      { tax: 21_500 },
      [
        `Price: ${formatCurrency(107_500)}`,
        `ticket-card-tax">Tax: ${formatCurrency(21_500)}`,
        `ticket-card-total"><strong>Total:</strong> ${formatCurrency(129_000)}`,
      ],
    ],
    [
      "adds the tax to the modifier total",
      "1000",
      { modifiers: [{ amount: 100, name: "Service charge" }], tax: 220 },
      [`ticket-card-total"><strong>Total:</strong> ${formatCurrency(1320)}`],
    ],
  ];
  for (const [name, pricePaid, onTheCard, shown] of adjustedCards) {
    test(name, () => {
      const html = oneCardPage(
        { attendee: { price_paid: pricePaid } },
        onTheCard,
      );
      expectIncludesAll(html, shown);
    });
  }

  test("adds no modifier rows or total when no modifier changed the price", () => {
    const html = oneCardPage({ attendee: { price_paid: "1500" } });
    assert(!html.includes("ticket-card-modifiers"));
    assert(!html.includes("ticket-card-total"));
    assert(!html.includes("ticket-card-tax"));
  });

  test("warns that a non-transferable ticket needs ID at the door", () => {
    const html = oneCardPage({
      listing: { nonTransferable: true, purchaseOnly: false },
    });
    expectIncludesAll(html, [
      "ticket-card-notice",
      "Non-transferable — ID required at entry",
    ]);
  });

  test("offers the file the organiser attached, behind its signed link", () => {
    const html = oneCardPage(
      { listing: { attachmentName: "Guide.pdf" } },
      { attachmentUrl: "/attachment/42?a=7&exp=1&sig=x" },
    );
    expectIncludesAll(html, [
      'href="/attachment/42?a=7&amp;exp=1&amp;sig=x"',
      "Download: Guide.pdf",
    ]);
  });

  test("leaves out the download when the thing hands out no file", () => {
    assert(
      !oneCardPage({ listing: { attachmentName: "" } }).includes(
        "attachment-link",
      ),
    );
  });

  test("a package card that names its members keeps each member's file", () => {
    // The package card replaces the per-member cards, so a bundle buyer would
    // otherwise lose the per-listing file a standalone card would have shown.
    const html = ticketViewPage(
      [
        {
          attachmentUrl: "/attachment/9?a=3&exp=1&sig=y",
          entry: testTokenEntry({
            attendee: { package_group_id: 7 },
            listing: { attachmentName: "Handbook.pdf", name: "Handbook" },
          }),
          token,
        },
      ],
      false,
      false,
      new Map([[7, { hideListings: false, name: "Welcome Pack" }]]),
    );
    expectIncludesAll(html, [
      "Welcome Pack",
      "Handbook",
      'href="/attachment/9?a=3&amp;exp=1&amp;sig=y"',
      "Download: Handbook.pdf",
    ]);
  });

  test("renders multi-day booking range when daily listing has duration > 1", () => {
    const cards = [
      {
        entry: testTokenEntry({
          attendee: { date: "2026-06-12" },
          listing: {
            durationDays: 3,
            listingType: "daily",
          },
        }),
        token,
      },
    ];
    const html = ticketViewPage(cards);
    // duration=3 starting 2026-06-12 → covers 12, 13, 14 inclusive.
    assertStringIncludes(html, "12–14 June 2026");
  });

  test("resolves a card description's img#N reference to the image's URL", async () => {
    await withRequestContext(() => {
      mergePageImageUrls(new Map([[7, "/image/poster.webp"]]));
      const cards = [
        {
          entry: testTokenEntry({
            listing: { description: "![Poster](img#7)" },
          }),
          token,
        },
      ];
      const html = ticketViewPage(cards);
      assertStringIncludes(
        html,
        '<div class="ticket-card-description"><p><img src="/image/poster.webp" alt="Poster"></p>',
      );
    });
  });

  test("renders an unresolved card description's reference as its alt text", async () => {
    await withRequestContext(() => {
      const cards = [
        {
          entry: testTokenEntry({
            listing: { description: "![Poster](img#7)" },
          }),
          token,
        },
      ];
      const html = ticketViewPage(cards);
      assertStringIncludes(
        html,
        '<div class="ticket-card-description"><p>Poster</p>',
      );
      assert(!html.includes('<img src=""'));
    });
  });
});
