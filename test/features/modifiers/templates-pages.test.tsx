import { assert, assertMatch, assertStringIncludes } from "@std/assert";
import { afterAll, beforeAll, describe, it } from "@std/testing/bdd";
import {
  adminModifierDeletePage,
  modifierPages,
} from "#features/modifiers/templates.tsx";
import { formatCurrency } from "#shared/currency/index.ts";
import {
  resetFeaturePageTest,
  setupFeaturePageTest,
} from "#test/ui/templates/admin/feature-page-test.ts";
import { withOwnerRole } from "#test-utils/admin-page-test.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { withEnv } from "#test-utils/env.ts";
import { testModifier } from "#test-utils/factories.ts";

const setupModifierPageTest = setupFeaturePageTest("modifiers");

describe("modifierPages list page", () => {
  beforeAll(setupModifierPageTest);
  afterAll(resetFeaturePageTest);

  it("renders a rule summary and edit link for each modifier", () => {
    const html = withOwnerRole(() =>
      modifierPages.listPage([
        testModifier({ calcKind: "percent", direction: "discount", id: 1 }),
        testModifier({
          calcKind: "fixed",
          calcValue: 500,
          direction: "charge",
          id: 2,
        }),
        testModifier({ calcKind: "multiply", calcValue: 1.5, id: 3 }),
      ]),
    );
    expectIncludesAll(html, [
      "Discount · 10%",
      "Charge · 500",
      "Multiply · ×1.5",
      'href="/admin/modifiers/new"',
      "/admin/modifiers/1/edit",
      "/admin/guide#modifiers",
    ]);
  });

  it("shows the trigger-maintained usage figures", () => {
    const html = withOwnerRole(() =>
      modifierPages.listPage([
        testModifier({
          id: 1,
          totalRevenue: 2500,
          totalUses: 7,
          usageCount: 3,
        }),
      ]),
    );
    expectIncludesAll(html, [
      "Uses",
      "Orders",
      "Revenue",
      // Each count/money column carries its own alignment class on the cell:
      // uses and orders are quantity columns, revenue is an amount column.
      '<td class="col-quantity">7</td>',
      '<td class="col-quantity">3</td>',
      `<td class="col-amount">${formatCurrency(2500)}</td>`,
    ]);
  });

  it("shows an empty state when there are no modifiers", () => {
    const html = withOwnerRole(() => modifierPages.listPage([]));
    assertStringIncludes(html, "<p>No modifiers configured.</p>");
  });

  it("hides create and edit actions in read-only mode", () => {
    using _env = withEnv({ READ_ONLY_FROM: "2020-01-01T00:00:00.000Z" });
    const html = withOwnerRole(() => modifierPages.listPage([testModifier()]));
    assert(!html.includes("Add Modifier"));
    assert(!html.includes("/admin/modifiers/1/edit"));
    assertStringIncludes(html, "Modifier");
  });
});

describe("modifierPages new page", () => {
  beforeAll(setupModifierPageTest);
  afterAll(resetFeaturePageTest);

  it("renders the create form", () => {
    const html = withOwnerRole(() => modifierPages.newPage());
    expectIncludesAll(html, [
      "Add Modifier",
      "Create Modifier",
      "Name",
      "Type",
      "Direction",
      'action="/admin/modifiers"',
      "/icons.svg#plus",
      // The create page marks the Modifiers section active in the admin nav.
      '<a class="active" href="/admin/modifiers">',
    ]);
    assertMatch(
      html,
      /<legend>Rule<\/legend>(?:(?!<\/fieldset>)[\s\S])*name="calcValue"/,
    );
    assertMatch(
      html,
      /<legend>Applies to<\/legend>(?:(?!<\/fieldset>)[\s\S])*name="code"/,
    );
  });
});

describe("adminModifierDeletePage", () => {
  beforeAll(setupModifierPageTest);
  afterAll(resetFeaturePageTest);

  it("renders a confirmation form keyed on the modifier name", () => {
    const html = withOwnerRole(() =>
      adminModifierDeletePage(testModifier({ name: "Loyalty" })),
    );
    expectIncludesAll(html, [
      "Delete Modifier",
      "Loyalty",
      'name="confirmIdentifier"',
      '<a class="active" href="/admin/modifiers">',
    ]);
    // Removing a modifier is not a data-loss action, so the confirm button is
    // not danger-styled (danger: false) — unlike the image/listing deletes.
    assert(!html.includes('class="danger"'));
  });
});
