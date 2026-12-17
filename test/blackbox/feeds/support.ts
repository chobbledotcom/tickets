/**
 * Shared black-box helpers for public listing feed suites.
 */

import { expect } from "@std/expect";
import * as v from "valibot";
import { integerAtLeast } from "#shared/validation/number.ts";
import { NonEmptyTextSchema } from "#shared/validation/string.ts";
import type { Api } from "#test/blackbox/api.ts";
import { createApp, inProcess } from "#test/blackbox/driver.ts";

const GroupResponse = v.object({
  group: v.looseObject({
    id: integerAtLeast(1),
    slug: NonEmptyTextSchema,
  }),
});

/** Create a group through the admin JSON API and return its id and slug. */
export const createGroup = async (
  api: Api,
  fields: { name: string } & Record<string, unknown>,
): Promise<{ id: number; slug: string }> => {
  const answer = await api.post("/api/admin/groups", {
    max_attendees: 0,
    ...fields,
  });
  expect(answer.status).toBe(201);
  return v.parse(GroupResponse, answer.body).group;
};

/** Fetch a public feed as an anonymous visitor and assert status and type. */
export const fetchFeed = async (
  path: "/feeds/listings.ics" | "/feeds/listings.rss",
): Promise<string> => {
  const page = await createApp(inProcess).get(path);
  expect(page.status).toBe(200);
  expect(page.headers.get("content-type")).toBe(
    path.endsWith(".ics")
      ? "text/calendar; charset=utf-8"
      : "application/rss+xml; charset=utf-8",
  );
  return page.html;
};

/** Split an ICS document into its VEVENT blocks (excluding the calendar header). */
export const veventBlocks = (ics: string): string[] =>
  ics
    .split("BEGIN:VEVENT\r\n")
    .slice(1)
    .map((block) => block.split("\r\nEND:VEVENT")[0] as string);
