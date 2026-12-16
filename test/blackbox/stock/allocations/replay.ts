import { expect } from "@std/expect";
import type { App, Page } from "#test/blackbox/driver.ts";
import { activityLogEntries } from "#test/blackbox/record-pages.ts";
import { followed } from "#test/blackbox/settings.ts";
import { pageRoot } from "#test-utils/test-browser/page.ts";
import { pageRegion, pageText } from "#test-utils/test-browser/parsing.ts";

/** A retry reports the current assignments without a new success or write. */
export const expectStockReplay = async (
  room: { readonly app: App; list(): Promise<readonly unknown[]> },
  submit: () => Promise<Page>,
  expected: string,
) => {
  const rows = await room.list();
  const log = await activityLogEntries(room.app);
  const page = await followed(room.app, await submit());
  expect(page.status).toBe(200);
  expect(
    pageText(pageRegion(page, "div.info[role=alert]", "Replay notice")),
  ).toBe(expected);
  expect(pageRoot(page).querySelector("div.success[role=alert]")).toBeNull();
  expect(await room.list()).toEqual(rows);
  expect(await activityLogEntries(room.app)).toEqual(log);
};
