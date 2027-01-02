/**
 * Non-HTTP technical invariants for `src/features/attributes/record.ts`:
 * primary-read write-mode batching for option creation under a lagging replica,
 * plus atomic SQLite transaction rollbacks when order writes or feature-enable
 * writes fail mid-request.
 */

import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import {
  allAttributesWithOptionsPart,
  getAttributeWithOptions,
} from "#features/attributes/db.ts";
import { adminApiChildCreate } from "#shared/admin-api/client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api/resources.ts";
import { adminApiTestTransport } from "#test-utils/admin-api-transport.ts";
import {
  createTestAttribute,
  createTestAttributeWithOptions,
} from "#test-utils/db-helpers/attributes.ts";
import { withFailingOrderTrigger } from "#test-utils/db-helpers/failing-order.ts";
import { recordPrimaryBatches } from "#test-utils/db-poison.ts";
import { describeWithAttributes } from "#test-utils/feature-suites.ts";
import { readTestPart } from "#test-utils/record-queries.ts";
import { adminFormPost } from "#test-utils/session.ts";
import { withFeatureWriteFailure } from "#test-utils/settings.ts";

describeWithAttributes(
  "records > attributes technical invariants",
  { db: true },
  () => {
    it("loads the attribute on the primary, so a lagging replica cannot 404 option creation", async () => {
      const attribute = await createTestAttribute("Guest Capacity");
      const calls = await recordPrimaryBatches(async () => {
        const answered = await adminApiChildCreate(
          adminApiTestTransport,
          ADMIN_API_RESOURCES.attributes,
          "options",
          attribute.id,
          { text: "20-200 guests" },
        );
        assertArrayIncludes(
          answered.attribute.options.map((option) => option.text),
          ["20-200 guests"],
        );
      });
      const attributeReads = calls.filter((call) =>
        call.sqls.some((sql) => sql.includes("FROM attributes AS attribute")),
      );
      expect(attributeReads.map((call) => call.mode)).toEqual([
        "write",
        "write",
      ]);
    });

    it("rolls back attribute and option creates when the sort-order write fails", async () => {
      await withFailingOrderTrigger("attributes", async () => {
        await expect(
          adminFormPost("/admin/attributes", { name: "Ghost" }),
        ).rejects.toThrow("order write failed");
      });
      expect(await readTestPart(allAttributesWithOptionsPart())).toEqual([]);

      const attribute = await createTestAttributeWithOptions("Fragile", []);
      await withFailingOrderTrigger("attribute_options", async () => {
        await expect(
          adminFormPost(`/admin/attributes/${attribute.id}/options`, {
            text: "Ghost",
          }),
        ).rejects.toThrow("order write failed");
      });
      expect((await getAttributeWithOptions(attribute.id))?.options).toEqual(
        [],
      );
    });

    it("rolls back attribute create and edit when enabling the feature fails", async () => {
      await expect(
        withFeatureWriteFailure(async () => {
          await adminFormPost("/admin/attributes", { name: "Hidden" });
        }),
      ).rejects.toThrow("feature enable failed");
      expect(await readTestPart(allAttributesWithOptionsPart())).toEqual([]);

      const attribute = await createTestAttributeWithOptions("Before", []);
      await expect(
        withFeatureWriteFailure(async () => {
          await adminFormPost(`/admin/attributes/${attribute.id}/edit`, {
            name: "After",
          });
        }),
      ).rejects.toThrow("feature enable failed");
      expect((await getAttributeWithOptions(attribute.id))?.name).toBe(
        "Before",
      );
    });
  },
);
