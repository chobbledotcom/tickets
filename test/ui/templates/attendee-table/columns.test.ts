import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  resetEffectiveDomain,
  setEffectiveDomainForTest,
} from "#shared/config.ts";
import { expectExcludesAll } from "#test-utils/assertions/absent.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testAttendee } from "#test-utils/factories.ts";
import { withSetting } from "#test-utils/settings.ts";
import {
  attendeeTableSuite,
  makeOpts,
  makeRow,
  namedListingRow,
  render,
} from "./shared.ts";

attendeeTableSuite(() => {
  describe("always-visible columns", () => {
    it("renders check-in button column", () => {
      const html = render(makeOpts());
      expectIncludesAll(html, ["Check in", "/checkin"]);
    });

    it("renders Name column", () => {
      const html = render(makeOpts());
      expectIncludesAll(html, ["<th>Name</th>", "John Doe"]);
    });

    it("links Name to the edit attendee page", () => {
      const html = render(
        makeOpts({
          rows: [makeRow({ attendee: testAttendee({ id: 7, name: "Jane" }) })],
        }),
      );
      assertStringIncludes(html, '<a href="/admin/attendees/7">Jane</a>');
    });

    it("shows owed-send badges only where admin links show", () => {
      const flagged = testAttendee({
        email_owed: 1,
        email_pending: 1,
        webhooks_pending: 1,
      });
      const staff = render(
        makeOpts({ rows: [makeRow({ attendee: flagged })] }),
      );
      expectIncludesAll(staff, ["Email not sent", "Webhooks not sent"]);
      const scanner = render(
        makeOpts({
          adminLinks: false,
          rows: [makeRow({ attendee: flagged })],
        }),
      );
      expectExcludesAll(scanner, ["Email not sent", "Webhooks not sent"]);
    });

    it("renders Qty column", () => {
      assertStringIncludes(
        render(makeOpts()),
        '<th class="col-quantity">Qty</th>',
      );
    });

    it("renders Ticket column with link", () => {
      setEffectiveDomainForTest("example.com");
      const html = (() => {
        try {
          return render(makeOpts());
        } finally {
          resetEffectiveDomain();
        }
      })();
      expectIncludesAll(html, [
        "<th>Order</th>",
        '<a href="https://example.com/t/test-token-1">test-token-1</a>',
      ]);
    });

    it("renders Registered column", () => {
      assertStringIncludes(render(makeOpts()), "<th>Ordered</th>");
    });

    it("does not render the moved Actions column", () => {
      const html = render(makeOpts());
      expectExcludesAll(html, [
        "<th>Actions</th>",
        ">Edit<",
        ">Delete<",
        "Re-send Notification",
        "/refund",
      ]);
    });
  });

  it("renders columns in the configured default order", () => {
    const rows = [
      namedListingRow(
        "Gala",
        testAttendee({
          address: "123 Main",
          email: "a@b.com",
          phone: "555",
          special_instructions: "VIP",
        }),
      ),
    ];
    const html = render(makeOpts({ rows, showDate: true, showListing: true }));
    const headers = [...html.matchAll(/<th(?:\s[^>]*)?>([^<]*)<\/th>/g)].map(
      (match) => match[1],
    );
    expect(headers).toEqual([
      "",
      "Date",
      "Name",
      "Listings",
      "Email",
      "Phone",
      "Address",
      "Special instructions",
      "Qty",
      "Order",
      "Ordered",
    ]);
  });

  describe("Listings column", () => {
    it("is hidden when showListing is false", () => {
      const html = render(makeOpts({ showListing: false }));
      expectExcludesAll(html, ["<th>Listings</th>", "listings-cell"]);
    });

    it("links the listing when showListing is true", () => {
      const html = render(
        makeOpts({
          rows: [makeRow({ listings: [{ id: 42, name: "Test Gala" }] })],
          showListing: true,
        }),
      );
      expectIncludesAll(html, [
        "<th>Listings</th>",
        '<a href="/admin/listing/42">Test Gala</a>',
      ]);
    });

    const groupedRowHtml = (): string =>
      render(
        makeOpts({
          rows: [
            makeRow({
              listings: [
                { id: 5, name: "Spring Fair" },
                { id: 3, name: "Autumn Ball" },
              ],
            }),
          ],
          showListing: true,
        }),
      );

    it("links grouped listings in row order", () => {
      assertStringIncludes(
        groupedRowHtml(),
        '<a href="/admin/listing/5">Spring Fair</a>, ' +
          '<a href="/admin/listing/3">Autumn Ball</a>',
      );
    });

    it("puts the complete grouped listing names in the title", () => {
      assertStringIncludes(
        groupedRowHtml(),
        '<span class="listings-cell" title="Spring Fair, Autumn Ball">',
      );
    });

    it("escapes listing names in links and titles", () => {
      const html = render(
        makeOpts({
          rows: [
            makeRow({
              listings: [{ id: 9, name: 'A <b>"wild"</b> & odd one' }],
            }),
          ],
          showListing: true,
        }),
      );
      assertStringIncludes(
        html,
        'title="A &lt;b&gt;&quot;wild&quot;&lt;/b&gt; &amp; odd one"',
      );
      assert(!html.includes("<b>"));
    });
  });

  describe("optional columns", () => {
    const fieldCases = [
      ["Email", "email", "test@example.com"],
      ["Phone", "phone", "555-1234"],
      ["Address", "address", "123 Main St"],
      ["Special instructions", "special_instructions", "Vegetarian"],
    ] as const;

    for (const [heading, field, value] of fieldCases) {
      it(`hides ${heading} when every value is blank`, () => {
        const attendee = testAttendee({ [field]: "" });
        assert(
          !render(makeOpts({ rows: [makeRow({ attendee })] })).includes(
            `<th>${heading}</th>`,
          ),
        );
      });

      it(`shows ${heading} when a value is present`, () => {
        const attendee = testAttendee({ [field]: value });
        const html = render(makeOpts({ rows: [makeRow({ attendee })] }));
        expectIncludesAll(html, [`<th>${heading}</th>`, value]);
      });
    }

    it("hides Date when showDate is false", () => {
      assert(!render(makeOpts({ showDate: false })).includes("<th>Date</th>"));
    });

    it("shows Date when showDate is true", () => {
      assertStringIncludes(
        render(makeOpts({ showDate: true })),
        "<th>Date</th>",
      );
    });

    it("renders phone as a normalized tel link", () => {
      const attendee = testAttendee({ phone: "07700 900000" });
      const html = render(makeOpts({ rows: [makeRow({ attendee })] }));
      expectIncludesAll(html, [
        'href="tel:+447700900000"',
        ">07700 900000</a>",
      ]);
    });

    it("uses the configured phone prefix", async () => {
      const attendee = testAttendee({ phone: "0234 567 8900" });
      const html = await withSetting({ phone_prefix: "+1" }, () =>
        render(makeOpts({ rows: [makeRow({ attendee })] })),
      );
      assertStringIncludes(html, 'href="tel:+12345678900"');
    });

    it("defaults the phone prefix to 44", () => {
      const attendee = testAttendee({ phone: "07700 900000" });
      assertStringIncludes(
        render(makeOpts({ rows: [makeRow({ attendee })] })),
        'href="tel:+447700900000"',
      );
    });

    // A roster where one person filled the field in and another did not: the
    // column shows for everyone, so the blank row must render an empty cell.
    const mixedRows = (field: "address" | "special_instructions") => [
      makeRow({ attendee: testAttendee({ id: 1, [field]: "Filled in" }) }),
      makeRow({ attendee: testAttendee({ id: 2, [field]: "" }) }),
    ];

    for (const [heading, field] of [
      ["Address", "address"],
      ["Special instructions", "special_instructions"],
    ] as const) {
      it(`renders a blank ${heading} cell beside a filled one`, () => {
        const html = render(makeOpts({ rows: mixedRows(field) }));
        expectIncludesAll(html, [
          `<th>${heading}</th>`,
          "Filled in",
          "<td></td>",
        ]);
      });
    }

    it("renders special instructions on one line", () => {
      const attendee = testAttendee({
        special_instructions: "Line 1\nLine 2",
      });
      const html = render(makeOpts({ rows: [makeRow({ attendee })] }));
      assertStringIncludes(html, "Line 1 Line 2");
      assert(!html.includes("Line 1, Line 2"));
    });
  });
});
