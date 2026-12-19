import { expect } from "@std/expect";
import type { App } from "#test/blackbox/driver.ts";
import {
  addBooking,
  addGroup,
  addListing,
  openShop,
} from "#test/blackbox/seed.ts";
import { expectIncludesAll } from "#test-utils/assertions.ts";
import { measureWarmRequest } from "#test-utils/record-queries.ts";

/** Check the first response after a change as well as the warm one. */
export const checkAdminPage =
  (app: App) =>
  async (path: string, limit: number, ...text: string[]) => {
    const visit = async () => {
      const page = await app.get(path);
      expect(page.status, path).toBe(200);
      expect(page.headers.get("cache-control")).toContain("no-store");
      expectIncludesAll(page.html, text);
      return page.html;
    };
    const { calls, result } = await measureWarmRequest(visit, visit);
    expect(calls, path).toBeLessThanOrEqual(limit);
    return result;
  };

export const adminReadShop = async () => {
  const { api, app } = await openShop();
  const group = await addGroup(api, "Exhibition");
  const day = await addListing(api, {
    group_ids: [group],
    max_attendees: 10,
    name: "Day ticket",
  });
  const night = await addListing(api, {
    max_attendees: 10,
    name: "Night ticket",
  });
  await addBooking(api, day, { name: "Amy Visitor" });
  return { api, app, check: checkAdminPage(app), day, group, night };
};
