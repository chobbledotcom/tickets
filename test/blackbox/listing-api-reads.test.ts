import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { times } from "#test-utils/arrays.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { makeParent } from "#test-utils/parents.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";
import { enablePublicApi } from "#test-utils/settings.ts";

describeWithEnv(
  "public listing API reads",
  { db: true, triggers: true },
  () => {
    for (const count of [1, 12, 17]) {
      it(`checks ${count} alternatives against one shared cap`, async () => {
        await enablePublicApi();
        const { children, parent } = await makeParent({
          children: times(count)((i) => ({
            maxAttendees: i === 15 ? 1 : 10,
            maxQuantity: 10,
          })),
          group: { maxAttendees: 4 },
          parent: { maxQuantity: 10 },
        });
        const app = createApp(inProcess);
        const get = async (suffix: string, budget: number) => {
          const read = () => app.get(`/api/listings/${parent.slug}${suffix}`);
          const { calls, result } = await measureWarmRequest(read, read);
          expect(result.status).toBe(200);
          expect(calls).toBeLessThanOrEqual(budget);
          return JSON.parse(result.html);
        };
        const { listing } = await get("", 4);
        expect(listing.maxPurchasable).toBe(4);
        expect(listing.children).toEqual(
          children.map((child) =>
            expect.objectContaining({
              maxPurchasable: Math.min(4, child.maxAttendees),
              slug: child.slug,
            }),
          ),
        );
        expect(await get("/availability?quantity=2", 5)).toEqual({
          available: true,
          children: children.map(({ maxAttendees, slug }) => ({
            available: maxAttendees >= 2,
            slug,
          })),
        });
      });
    }
  },
);
