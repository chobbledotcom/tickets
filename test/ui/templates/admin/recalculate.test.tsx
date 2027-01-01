import { assert, assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { beforeAll, describe, it } from "@std/testing/bdd";
import { RECALCULATE_FIELD_NAME } from "#shared/recalculate-fields.ts";
import {
  adminRecalculatePage,
  type RecalculateRow,
} from "#templates/admin/recalculate.tsx";
import {
  setupAdminPageTest,
  withOwnerRole,
} from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";

const rows: RecalculateRow[] = [
  {
    current: "3 stored",
    label: "Booked places",
    name: "bookedQuantity",
    recalculated: "5 counted",
  },
  {
    current: "7 stored",
    label: "Tickets sold",
    name: "ticketsCount",
    recalculated: "8 counted",
  },
];

const renderPage = (error?: string, success?: string): string =>
  withOwnerRole(() =>
    adminRecalculatePage({
      action: "/admin/synthetic/recalculate",
      currentLabel: "Stored value",
      description: "Choose totals & save.",
      error,
      recalculatedLabel: "Counted value",
      route: "settings",
      rows,
      submitLabel: "Apply selected totals",
      success,
      title: "Recalculate synthetic totals",
    }),
  );

describe("admin recalculate page", () => {
  beforeAll(setupAdminPageTest);

  it("renders each selectable row in order with current and counted values", () => {
    const html = renderPage();

    expectIncludesAll(html, [
      'action="/admin/synthetic/recalculate"',
      "<p>Choose totals &amp; save.</p>",
      "<th></th><th>Stored value</th><th>Counted value</th>",
      `<th scope="row"><label><input name="${RECALCULATE_FIELD_NAME}" type="checkbox" value="bookedQuantity"> Booked places</label></th>`,
      "<td>3 stored</td><td>5 counted</td>",
      `<th scope="row"><label><input name="${RECALCULATE_FIELD_NAME}" type="checkbox" value="ticketsCount"> Tickets sold</label></th>`,
      "<td>7 stored</td><td>8 counted</td>",
    ]);
    expect(html.indexOf('value="bookedQuantity"')).toBeLessThan(
      html.indexOf('value="ticketsCount"'),
    );
    assertStringIncludes(html, "Apply selected totals");
  });

  it("renders a recalculation error", () => {
    const html = renderPage("Choose at least one total.");

    assertStringIncludes(
      html,
      '<div autofocus class="error" role="alert" tabindex="-1">Choose at least one total.</div>',
    );
    assert(!html.includes('class="success"'));
  });

  it("renders a recalculation success notice", () => {
    const html = renderPage(undefined, "Totals recalculated.");

    assertStringIncludes(
      html,
      '<div class="success" role="alert">Totals recalculated.</div>',
    );
    assert(!html.includes('class="error"'));
  });
});
