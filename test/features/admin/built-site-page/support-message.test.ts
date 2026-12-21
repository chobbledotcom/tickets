/** The built-site page's own pieces: the guide link under every tab and the
 * Support message tab's picture table. */

import { assert, assertStringIncludes } from "@std/assert";
import { it } from "@std/testing/bdd";
import { stub } from "@std/testing/mock";
import { supportMessageApi } from "#shared/site-support-message.ts";
import { makeImage } from "#test-utils/admin-images.ts";
import { expectFormError } from "#test-utils/assertions/redirect.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { createTestBuiltSite } from "#test-utils/db-helpers/built-sites.ts";
import { withEnv } from "#test-utils/env.ts";
import { adminFormPost, adminGet } from "#test-utils/session.ts";

/** Make the support-message read answer with this error. */
const failingRead = (error: string) =>
  stub(supportMessageApi, "readSupportMessage", () => {
    Deno.env.set("READ_ONLY_FROM", "2020-01-01T00:00:00.000Z");
    return Promise.resolve({ error, ok: false as const });
  });

/** Make the support-message write answer with this error. */
const failingSet = (error: string) =>
  stub(supportMessageApi, "setSupportMessage", () =>
    Promise.resolve({ error, ok: false as const }),
  );

describeWithEnv(
  "built-site page",
  { db: true, env: { BUNNY_API_KEY: "k", CAN_BUILD_SITES: "true" } },
  () => {
    it("links the built sites guide section under the page", async () => {
      const site = await createTestBuiltSite({
        hostingId: "8300",
        name: "Guided Site",
      });

      const html = await (
        await adminGet(`/admin/built-sites/${site.id}`)
      ).text();

      expectIncludesAll(html, [
        'class="guide-footer"',
        'href="/admin/guide#built-sites"',
        "Built sites guide",
      ]);
    });

    it("resolves a refused draft's picture when the follow-up read fails", async () => {
      const site = await createTestBuiltSite({
        hostingId: "8301",
        name: "Draft Pictures",
      });
      const image = await makeImage("DraftPoster");
      using _read = failingRead("Read support message failed (500): outage");
      using _set = failingSet("Set support message failed (500): try later");
      // The deadline passes while the host reads the saved message.
      using _env = withEnv({ READ_ONLY_FROM: undefined });
      const { response } = await adminFormPost(
        `/admin/built-sites/${site.id}/support-message`,
        { supportMessage: `![DraftPoster](img#${image.id})` },
      );
      const html = await expectFormError(response, "try later", 502);
      assertStringIncludes(
        html,
        `<img src="/image/${image.filename}" alt="DraftPoster">`,
      );
      assert(!html.includes("img#"));
    });
  },
);
