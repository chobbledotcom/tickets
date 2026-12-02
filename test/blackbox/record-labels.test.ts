/**
 * The words that each record page uses for its record: the heading and the
 * button of its create page, the delete action on its Actions tab, the
 * heading, the name box and the button of its delete page, and the name that
 * a wrong confirmation says it wanted. One row for each kind of record.
 */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import { EXPECTED } from "#test/blackbox/record-labels-expected.ts";
import { labelsOf, type Shop } from "#test/blackbox/record-labels-faces.ts";
import { SUBJECTS } from "#test/blackbox/record-labels-subjects.ts";
import { loggedInWithFeatures, openApi } from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { withEnv } from "#test-utils/env.ts";

/** What every record's pages say, one record after another. */
const allLabels = async (shop: Shop): Promise<Record<string, string[]>> =>
  Object.fromEntries(
    await Object.entries(SUBJECTS).reduce<Promise<[string, string[]][]>>(
      async (done, [name, pagesOf]) => [
        ...(await done),
        [name, await labelsOf(shop.app, await pagesOf(shop))],
      ],
      Promise.resolve([]),
    ),
  );

describeWithEnv(
  "what a record page calls its record",
  { db: true, storage: "local" },
  () => {
    test("each record page uses the words that it used before", async () => {
      using _env = withEnv({ CAN_BUILD_SITES: "true" });
      const app = await loggedInWithFeatures();
      expect(await allLabels({ api: await openApi(app), app })).toEqual(
        EXPECTED,
      );
    });
  },
);
