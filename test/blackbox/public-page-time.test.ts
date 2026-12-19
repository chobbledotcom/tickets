// test-groups: run-alone
import { expect } from "@std/expect";
import { it } from "@std/testing/bdd";
import { FakeTime } from "@std/testing/time";
import { assignListing, topLevel } from "#test/blackbox/categories/support.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";
import { getHeader } from "#test-utils/assertions.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import {
  createPackageWithMember,
  createTestGroup,
} from "#test-utils/db-helpers/groups.ts";
import {
  createDailyTestListing,
  createTestListing,
} from "#test-utils/db-helpers/listings.ts";
import { createTestSitePage } from "#test-utils/db-helpers/misc.ts";
import { withEnv } from "#test-utils/env.ts";
import { rawDbClient } from "#test-utils/raw-db.ts";
import { recordQueries } from "#test-utils/record-queries.ts";
import { mockRequest } from "#test-utils/request.ts";
import { adminFormPost } from "#test-utils/session.ts";
import {
  enableFeature,
  enablePublicSite,
  useSetting,
} from "#test-utils/settings.ts";

const visit = (path: string, tag?: string): Promise<Response> =>
  inProcess(
    mockRequest(path, tag ? { headers: { "if-none-match": tag } } : {}),
  );

const tagWithText = async (path: string, text: string): Promise<string> => {
  const response = await visit(path);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain(text);
  return getHeader(response, "etag");
};

/** Run any due maintenance before the test records its first validator. */
const warmMaintenance = async (at: number): Promise<void> => {
  using _clock = new FakeTime(at);
  expect((await visit("/")).status).toBe(200);
};

/** Keep the old representation until the last unchanged millisecond. */
const expectTimedChange = async (
  pages: ReadonlyArray<readonly [path: string, oldText: string]>,
  start: string,
  elapsed: number,
): Promise<void> => {
  await warmMaintenance(Date.parse(start) + elapsed + 1);
  using clock = new FakeTime(start);
  const saved = await Promise.all(
    pages.map(async ([path, text]) => ({
      path,
      tag: await tagWithText(path, text),
      text,
    })),
  );
  clock.tick(elapsed);
  for (const { path, tag } of saved) {
    expect((await visit(path, tag)).status).toBe(304);
  }
  clock.tick(1);
  for (const { path, tag, text } of saved) {
    const changed = await visit(path, tag);
    expect(changed.status).toBe(200);
    expect(await changed.text()).not.toContain(text);
  }
};

describeWithEnv("public page time limits", { db: true }, () => {
  useSetting({ order_enabled: true });

  it("drops the package and its navigation link after its last member closes", async () => {
    await enablePublicSite();
    const { group } = await createPackageWithMember("Night package", {
      closesAt: "2027-01-05T18:00",
      hidden: true,
    });
    const page = await createTestSitePage("night-shows");
    await adminFormPost(`/admin/site/pages/${page.id}/items`, {
      itemId: String(group.id),
      itemType: "group",
    });
    const link = `/ticket/${group.slug}`;
    const start = "2027-01-05T17:59:59.999Z";
    await warmMaintenance(Date.parse(start) + 2);
    const reads: string[] = [];
    const restore = recordQueries(reads);
    try {
      using clock = new FakeTime(start);
      const path = "/page/night-shows";
      const first = await tagWithText(path, link);
      const before = reads.length;
      const tag = await tagWithText(path, link);
      expect(reads.length - before).toBe(2);
      expect(tag).toBe(first);
      clock.tick(1);
      expect((await visit(path, tag)).status).toBe(304);
      clock.tick(1);
      const closed = await visit(path, tag);
      expect(closed.status).toBe(200);
      expect(await closed.text()).not.toContain(link);
    } finally {
      restore();
    }
    const pages = [
      ["/sitemap.xml", link],
      ["/feeds/listings.rss", link],
      ["/feeds/listings.ics", link],
      ["/order", group.name],
      ["/listings", link],
    ] as const;
    await expectTimedChange(pages, start, 1);
  });

  it("drops a public group from the feeds after its last open member closes", async () => {
    await enablePublicSite();
    const group = await createTestGroup({ name: "Folk evening" });
    await createTestListing({
      closesAt: "2027-01-05T18:00",
      groupId: group.id,
      name: "Normal tier",
    });
    const link = `/ticket/${group.slug}`;
    await expectTimedChange(
      [
        ["/feeds/listings.rss", link],
        ["/feeds/listings.ics", link],
      ],
      "2027-01-05T17:59:59.999Z",
      1,
    );
  });

  it("does not stamp a public calendar with the time of the request", async () => {
    await enablePublicSite();
    const { group, member } = await createPackageWithMember("Weekend", {
      name: "Pass",
    });
    const second = await createTestListing({
      groupId: group.id,
      name: "Encore",
    });
    const standalone = await createTestListing({ name: "Solo" });
    await rawDbClient().execute({
      args: [member.id, second.id, member.id, second.id, standalone.id],
      sql: `UPDATE listings SET created = CASE id
        WHEN ? THEN '2026-06-01T09:12:34.000Z'
        WHEN ? THEN '2026-06-02T14:30:01.000Z'
        ELSE '2026-06-01T09:12:34.000Z' END WHERE id IN (?, ?, ?)`,
    });
    using clock = new FakeTime("2027-01-05T12:00:00Z");
    const path = "/feeds/listings.ics";
    const first = await (await visit(path)).text();
    expect(first).toContain(
      `UID:package-${group.id}@localhost\r\nDTSTAMP:20260602T143001Z`,
    );
    expect(first).toContain(
      `UID:listing-${standalone.id}@localhost\r\nDTSTAMP:20260601T091234Z`,
    );
    expect(first).not.toContain(`UID:listing-${member.id}@`);
    clock.tick(60_000);
    expect(await (await visit(path)).text()).toBe(first);

    await rawDbClient().execute({
      args: [member.id],
      sql: "UPDATE listings SET created = '2026-06-03T11:47:00.000Z' WHERE id = ?",
    });
    const revised = await (await visit(path)).text();
    expect(revised).toContain(
      `UID:package-${group.id}@localhost\r\nDTSTAMP:20260603T114700Z`,
    );
    expect(revised).toContain(
      `UID:listing-${standalone.id}@localhost\r\nDTSTAMP:20260601T091234Z`,
    );
  });

  it("stops offering a book link at the site's read-only cutoff", async () => {
    await enablePublicSite();
    const listing = await createTestListing();
    using _env = withEnv({ READ_ONLY_FROM: "2027-01-05T18:00:00Z" });
    const link = `href="/ticket/${listing.slug}"`;
    await expectTimedChange(
      [["/listings", link]],
      "2027-01-05T17:59:59.999Z",
      0,
    );
  });
});

describeWithEnv("public date filter time limit", { db: true }, () => {
  useSetting({ order_enabled: true, timezone: "Europe/London" });

  it("expires the selected date at local midnight after the clocks advance", async () => {
    await enablePublicSite();
    await enableFeature("categories");
    const owner = createApp(inProcess);
    await owner.logIn();
    const category = await topLevel(owner, "Daily shows");
    const listing = await createDailyTestListing();
    const date = "2027-03-28";
    await assignListing(owner, listing.id, category.id);
    const link = `href="/ticket/${listing.slug}?date=${date}"`;
    await expectTimedChange(
      [
        [`/listings?date=${date}`, link],
        [`/category/${category.slug}?date=${date}`, link],
        [`/order?start_date=${date}`, "data-order-state-label></span>"],
      ],
      "2027-03-28T00:00:00Z",
      23 * 3_600_000 - 1,
    );
  });
});
