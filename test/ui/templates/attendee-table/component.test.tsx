import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  resetEffectiveDomain,
  setEffectiveDomainForTest,
} from "#shared/config.ts";
import { configurableTableLayouts } from "#shared/tables/configurable.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { testAttendee } from "#test-utils/factories.ts";
import { testRadioQuestion } from "#test-utils/factories-questions.ts";
import { withSetting } from "#test-utils/settings.ts";
import {
  attendeeTableSuite,
  makeOpts,
  makeRow,
  render,
  zaraAliceRows,
} from "./shared.ts";

attendeeTableSuite(() => {
  describe("component", () => {
    it("orchestrates a supplied layout, filters, and column context", async () => {
      const columnLayout = configurableTableLayouts.attendee.parse(
        '{{registered | date: "%Y"}}, {{phone}}, {{ticket}}',
      );
      const attendee = testAttendee({
        created: "2026-04-05T12:00:00Z",
        phone: "0234 567 8900",
        ticket_token: "custom-token",
      });
      setEffectiveDomainForTest("tickets.example.test");
      const html = await (async () => {
        try {
          return await withSetting({ phone_prefix: "+1" }, () =>
            render(
              makeOpts({
                columnLayout,
                rows: [makeRow({ attendee })],
              }),
            ),
          );
        } finally {
          resetEffectiveDomain();
        }
      })();

      expectIncludesAll(html, [
        "<thead><tr><th>Ordered</th><th>Phone</th><th>Order</th></tr></thead>",
        "<td>2026</td>",
        'href="tel:+12345678900"',
        '<a href="https://tickets.example.test/t/custom-token">custom-token</a>',
      ]);
      assert(!html.includes("Check in"));
    });

    it("uses the saved default layout and default phone prefix", () => {
      const attendee = testAttendee({ phone: "07700 900000" });
      const html = render(makeOpts({ rows: [makeRow({ attendee })] }));

      expectIncludesAll(html, [
        'class="link-button checkin"',
        "<th>Name</th>",
        "<th>Phone</th>",
        'href="tel:+447700900000"',
      ]);
    });

    it("sorts rows unless the caller marks them as presorted", () => {
      const sorted = render(
        makeOpts({ rows: zaraAliceRows(), showListing: true }),
      );
      const presorted = render(
        makeOpts({
          presorted: true,
          rows: zaraAliceRows(),
          showListing: true,
        }),
      );

      expect(sorted.indexOf("Alice")).toBeLessThan(sorted.indexOf("Zara"));
      expect(presorted.indexOf("Zara")).toBeLessThan(
        presorted.indexOf("Alice"),
      );
    });

    it("drops empty question data but maps populated answers into context", () => {
      const empty = render(
        makeOpts({
          questionData: { attendeeAnswerMap: new Map(), questions: [] },
        }),
      );
      const populated = render(
        makeOpts({
          questionData: {
            attendeeAnswerMap: new Map([[1, [10]]]),
            questions: [testRadioQuestion(2, "Meal?", [[10, "Vegan"]])],
          },
        }),
      );

      assert(!empty.includes("<th>Answers</th>"));
      expectIncludesAll(populated, [
        "<th>Answers</th>",
        '<span title="Meal?: Vegan">Vegan</span>',
      ]);
    });

    it("marks only servicing rows with servicing attributes", () => {
      const html = render(
        makeOpts({
          columnLayout: configurableTableLayouts.attendee.parse("{{name}}"),
          presorted: true,
          rows: [
            makeRow({ attendee: testAttendee({ id: 1, name: "Regular" }) }),
            makeRow({
              attendee: testAttendee({
                id: 2,
                kind: "servicing",
                name: "Delivery",
              }),
            }),
          ],
        }),
      );

      expectIncludesAll(html, [
        "<tbody><tr><td>",
        '<tr class="servicing-event" data-servicing="true"><td>',
      ]);
      expect(html.match(/data-servicing="true"/g)).toHaveLength(1);
    });

    it("uses custom and translated empty messages", () => {
      const layout = configurableTableLayouts.attendee.parse("{{name}}");
      const translated = render(makeOpts({ columnLayout: layout, rows: [] }));
      const custom = render(
        makeOpts({
          columnLayout: layout,
          emptyMessage: "Pick a day",
          rows: [],
        }),
      );

      assertStringIncludes(translated, '<td colspan="1">No customers yet</td>');
      assertStringIncludes(custom, '<td colspan="1">Pick a day</td>');
      assert(!custom.includes("No customers yet"));
    });
  });
});
