/**
 * Non-HTTP technical invariants for `src/shared/records/attributes.ts`:
 * primary-read write-mode batching for option creation under a lagging replica,
 * plus atomic SQLite transaction rollbacks when order writes or feature-enable
 * writes fail mid-request.
 */

import type { TransactionMode } from "@libsql/client";
import { assertArrayIncludes } from "@std/assert";
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import {
  getAllAttributesWithOptions,
  getAttributeWithOptions,
} from "#db/attributes.ts";
import { getDb } from "#db/client.ts";
import { adminApiChildCreate } from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import { adminApiTestTransport } from "#test-utils/admin-api-transport.ts";
import {
  createTestAttribute,
  createTestAttributeWithOptions,
} from "#test-utils/db-helpers/attributes.ts";
import { withFailingOrderTrigger } from "#test-utils/db-helpers/failing-order.ts";
import { withEnv } from "#test-utils/env.ts";
import { describeWithAttributes } from "#test-utils/feature-suites.ts";
import { adminFormPost } from "#test-utils/session.ts";
import { withFeatureWriteFailure } from "#test-utils/settings.ts";

describeWithAttributes(
  "records > attributes technical invariants",
  { db: true },
  () => {
    it("loads the attribute on the primary, so a lagging replica cannot 404 option creation", async () => {
      const attribute = await createTestAttribute("Guest Capacity");
      const realBatch = getDb().batch.bind(getDb());
      const calls: { mode: string; sqls: string[] }[] = [];
      using _env = withEnv({ DB_URL: "http://primary.example" });
      {
        using _batchStub = stub(
          getDb(),
          "batch",
          (statements: unknown, mode?: TransactionMode) => {
            // single-assignment-ignore: test spy records intercepted batch calls
            calls.push({
              mode: mode ?? "",
              sqls: (statements as { sql: string }[]).map(({ sql }) => sql),
            });
            return realBatch(statements as never, mode);
          },
        );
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
      }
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
      expect(await getAllAttributesWithOptions()).toEqual([]);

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
      expect(await getAllAttributesWithOptions()).toEqual([]);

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
