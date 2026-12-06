import { assert } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it as test } from "@std/testing/bdd";
import {
  DashboardGrid,
  KeyValueList,
  Panel,
  StatStrip,
} from "#templates/components/dashboard.tsx";
import { expectIncludesAll } from "#test-utils/assertions.ts";

const expectEmptyListReturnsNull = (
  render: (props: { items: readonly (null | undefined)[] }) => unknown,
): void => {
  expect(render({ items: [] })).toBeNull();
  expect(render({ items: [null, undefined] })).toBeNull();
};

describe("dashboard layout primitives", () => {
  describe("StatStrip", () => {
    test("returns null when empty or containing only nullish items", () => {
      expectEmptyListReturnsNull(StatStrip);
    });

    test("renders compact metric items with optional details", () => {
      const html = String(
        StatStrip({
          items: [
            { detail: "1 of 2 checked in", label: "Tickets", value: "2" },
            null,
            { label: "Payment", value: "Free" },
          ],
        }),
      );
      expectIncludesAll(html, [
        '<dl class="stat-strip">',
        "<dt>Tickets</dt>",
        '<div class="stat-value">2</div>',
        '<div class="stat-detail">1 of 2 checked in</div>',
        "<dt>Payment</dt>",
        '<div class="stat-value">Free</div>',
      ]);
      // Only the item carrying a detail renders a stat-detail block.
      expect(html.match(/class="stat-detail"/g)).toHaveLength(1);
    });
  });

  describe("Panel", () => {
    test("renders header, body, optional action, flush body, custom class, and footer", () => {
      const plain = String(Panel({ children: <p>Body</p>, title: "Overview" }));
      expectIncludesAll(plain, [
        '<section class="panel">',
        '<header class="panel-header"><h3>Overview</h3></header>',
        '<div class="panel-body"><p>Body</p></div>',
      ]);
      assert(!plain.includes("panel-action"));
      assert(!plain.includes("panel-footer"));
      assert(!plain.includes("panel-body--flush"));

      const full = String(
        Panel({
          action: <a href="/all">View all</a>,
          children: (
            <table>
              <tr>
                <td>Row</td>
              </tr>
            </table>
          ),
          className: "extra-panel",
          flush: true,
          footer: <button type="button">Action</button>,
          title: "Bookings",
        }),
      );
      expectIncludesAll(full, [
        '<section class="panel extra-panel">',
        '<div class="panel-action"><a href="/all">View all</a></div>',
        '<div class="panel-body panel-body--flush">',
        '<footer class="panel-footer"><button type="button">Action</button></footer>',
      ]);
    });
  });

  describe("DashboardGrid", () => {
    test("supports asymmetric (default) and even layouts with optional class", () => {
      const asymmetric = String(
        DashboardGrid({ main: <p>Main</p>, side: <p>Side</p> }),
      );
      expectIncludesAll(asymmetric, [
        '<div class="dashboard-grid dashboard-grid--asymmetric">',
        '<div class="dashboard-col dashboard-col--main"><p>Main</p></div>',
        '<div class="dashboard-col dashboard-col--side"><p>Side</p></div>',
      ]);

      const even = String(
        DashboardGrid({
          className: "wide",
          layout: "even",
          main: <p>Left</p>,
          side: <p>Right</p>,
        }),
      );
      expectIncludesAll(even, [
        '<div class="dashboard-grid dashboard-grid--even wide">',
      ]);
    });
  });

  describe("KeyValueList", () => {
    test("returns null when empty or all items are nullish", () => {
      expectEmptyListReturnsNull(KeyValueList);
    });

    test("renders plain, internal-linked, and external-linked rows", () => {
      const html = String(
        KeyValueList({
          items: [
            { label: "Name", value: "Alice" },
            { href: "/admin/invoices/1", label: "Invoice", value: "INV-1" },
            {
              external: true,
              href: "https://example.com/t/abc",
              label: "Ticket",
              value: "abc",
            },
            null,
          ],
        }),
      );
      expectIncludesAll(html, [
        '<dl class="kv-list">',
        "<dt>Name</dt><dd>Alice</dd>",
        '<dt>Invoice</dt><dd><a href="/admin/invoices/1">INV-1</a></dd>',
        '<dt>Ticket</dt><dd><a href="https://example.com/t/abc" rel="noopener" target="_blank">abc</a></dd>',
      ]);
    });
  });
});
