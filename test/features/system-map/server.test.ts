import { assertStringIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import {
  assertAdminHtml,
  cachedAdminPage,
} from "#test-utils/assertions/html.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { laggingReplica } from "#test-utils/raw-db.ts";
import { plantSumupRecoveryRow } from "#test-utils/sumup.ts";

/** What each section of the page shows on a new site. */
/* jscpd:ignore-start -- static data, not code */
const SECTIONS: readonly (readonly [string, readonly string[]])[] = [
  [
    "renders every machine section with its diagram data",
    [
      "<h1>System map</h1>",
      'data-schema-atlas-machine="refund"',
      'data-schema-atlas-machine="review"',
      'data-schema-atlas-machine="row"',
      'id="schema-atlas-data"',
    ],
  ],
  [
    "renders the live check with a clean answer",
    [
      'id="schema-check"',
      "Live check",
      "All stored records fit the system rules.",
    ],
  ],
  [
    "answers clean when no SumUp money is unanswered",
    [
      'id="schema-unanswered"',
      "Money nobody has answered for",
      "No SumUp checkout needs your attention.",
    ],
  ],
];
/* jscpd:ignore-end */

describeWithEnv("server (admin schema map)", { db: true }, () => {
  const page = cachedAdminPage("/admin/schema");

  describe("GET /admin/schema", () => {
    for (const [name, fragments] of SECTIONS) {
      it(name, async () => {
        expectIncludesAll(await page(), [...fragments]);
      });
    }

    it("answers the map question in the static list", async () => {
      const html = await page("Your decision needed: some money is back");
      // The one-exit owner decision shows exactly its own way forward.
      assertStringIncludes(
        html,
        "You confirm the money came back → Money back",
      );
      // The page names no real payment anywhere.
      expect(html).not.toMatch(/\/admin\/privacy\/refunds\/\d+/);
    });

    it("lists an unknown SumUp state with its record id", async () => {
      await plantSumupRecoveryRow("co_atlas_unknown", "abandoned", null);

      await assertAdminHtml(
        "/admin/schema",
        "A SumUp recovery record has a state this site does not know.",
        "<code>idx_co_atlas_unknown</code>",
        "<code>abandoned</code>",
      );
    });

    it("counts and lists a SumUp row that still owes money", async () => {
      using _lag = laggingReplica();
      await assertAdminHtml(
        "/admin/schema",
        "No SumUp checkout needs your attention.",
      );
      await plantSumupRecoveryRow(
        "co_atlas_owed",
        "owed",
        "2999-01-01T00:00:00.000Z",
      );

      await assertAdminHtml(
        "/admin/schema",
        "1 checkout needs an answer.",
        "Money not accounted for",
        "<code>idx_co_atlas_owed</code>",
      );
    });
  });
});
