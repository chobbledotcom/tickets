/**
 * A delete that names the record wrongly is refused, says which name it
 * wanted, and leaves the record in place. One row for each kind of record
 * that a person deletes by typing its name, on the delete page and over the
 * admin API.
 */

import { expect } from "@std/expect";
import { it as test } from "@std/testing/bdd";
import * as v from "valibot";
import { ADMIN_FEATURES } from "#shared/admin-features.ts";
import type { Api } from "#test/blackbox/api.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";
import {
  addBooking,
  addGroup,
  addListing,
  openApi,
} from "#test/blackbox/seed.ts";
import { describeWithEnv } from "#test-utils/db.ts";
import { decodeEntities } from "#test-utils/test-browser/parsing.ts";

const WRONG = "Not the name";

/** One way to delete a record, and how its refusal names the field. */
interface Delete {
  label: string;
  path: string;
}

/** One record that a person deletes by typing its name. */
interface Doomed {
  api?: Delete;
  /** An API address that names the record while it exists, for a record
   * that has no delete page. */
  keptAt?: string;
  /** The name that the record shows. */
  name: string;
  page?: Delete;
}

/** A seeded shop: the owner with every feature on, and its records. */
interface Shop {
  api: Api;
  app: App;
  rows: Doomed[];
}

const pageMessage = (label: string): string =>
  `${label} does not match. Please type the exact ${label.toLowerCase()} to confirm deletion.`;

const apiMessage = (label: string): string =>
  `${label} does not match. Please provide the exact ${label.toLowerCase()} in confirm_identifier.`;

/** The words of a page, without its tags. */
const pageText = (html: string): string =>
  decodeEntities(html.replaceAll(/<[^>]+>/g, " ").replaceAll(/\s+/g, " "));

const IdRow = v.looseObject({ id: v.number() });

/** The id of the `key` record in a create that answered 201. */
const createdId = async (
  api: Api,
  path: string,
  key: string,
  body: unknown,
): Promise<number> => {
  const answer = await api.post(path, body);
  if (answer.status !== 201) {
    throw new Error(
      `${path} answered ${answer.status}: ${JSON.stringify(answer.body)}`,
    );
  }
  return v.parse(v.object({ [key]: IdRow }), answer.body)[key]!.id;
};

/** The id of the first child that a create of a child answered with. */
const childId = async (
  api: Api,
  path: string,
  parentKey: string,
  childrenKey: string,
  body: unknown,
): Promise<number> => {
  const answer = await api.post(path, body);
  const parent = v.parse(
    v.object({
      [parentKey]: v.looseObject({ [childrenKey]: v.tuple([IdRow]) }),
    }),
    answer.body,
  )[parentKey]!;
  return parent[childrenKey]![0].id;
};

/** The numbers that the page links to under `prefix`. */
const linkedIds = async (
  app: App,
  page: string,
  prefix: string,
): Promise<Set<number>> => {
  const { html } = await app.get(page);
  const links = html.matchAll(new RegExp(`href="${prefix}/(\\d+)[/"]`, "g"));
  return new Set([...links].map((found) => Number(found[1])));
};

/** The one record that `add` puts on the list at `page`. */
const addedThrough = async (
  app: App,
  page: string,
  add: () => Promise<unknown>,
): Promise<number> => {
  const before = await linkedIds(app, page, page);
  await add();
  const added = [...(await linkedIds(app, page, page))].filter(
    (id) => !before.has(id),
  );
  if (added.length !== 1) throw new Error(`${page} shows no one new record.`);
  return added[0]!;
};

/** A record with a delete page and an API delete. */
const both = (
  name: string,
  page: string,
  api: string,
  label: string,
  apiLabel = label,
): Doomed => ({
  api: { label: apiLabel, path: api },
  name,
  page: { label, path: page },
});

const seededShop = async (): Promise<Shop> => {
  const app = createApp(inProcess);
  await app.logIn();
  for (const { slug } of ADMIN_FEATURES) {
    await app.submit(`/admin/features/${slug}`, { enabled: "true" });
  }
  const keyId = await addedThrough(app, "/admin/api-keys", () =>
    openApi(app, "Robot key"),
  );
  const api = await openApi(app);
  const listing = await addListing(api, { max_attendees: 5, name: "Big Show" });
  const groupId = await addGroup(api, "Summer Club");
  const attendeeId = await addBooking(api, listing, { name: "Ann Lee" });
  const attributeId = await createdId(
    api,
    "/api/admin/attributes",
    "attribute",
    {
      name: "Size",
    },
  );
  const optionId = await childId(
    api,
    `/api/admin/attributes/${attributeId}/options`,
    "attribute",
    "options",
    { text: "Large" },
  );
  const questionId = await createdId(api, "/api/admin/questions", "question", {
    display_type: "radio",
    text: "Diet?",
  });
  const answerId = await childId(
    api,
    `/api/admin/questions/${questionId}/answers`,
    "question",
    "answers",
    { text: "Vegan" },
  );
  const pageId = await createdId(api, "/api/admin/site-pages", "page", {
    name: "About Us",
    slug: "about-us",
  });
  const sourceId = await createdId(
    api,
    "/api/admin/external-sources",
    "source",
    {
      name: "Carrier",
      url_pattern: "https://carrier.example/{external_id}",
    },
  );
  const linkId = await createdId(
    api,
    `/api/admin/external-sources/${sourceId}/links`,
    "link",
    { external_id: "INV-1", link_id: listing.id, link_type: "listing" },
  );
  const redirectId = await createdId(api, "/api/admin/redirects", "redirect", {
    from_path: "/old-page",
    to_url: "/new-page",
  });
  const statusId = await createdId(
    api,
    "/api/admin/attendee-statuses",
    "status",
    {
      name: "VIP",
    },
  );
  const holidayId = await createdId(api, "/api/admin/holidays", "holiday", {
    end_date: "2030-12-26",
    name: "Winter Break",
    start_date: "2030-12-25",
  });
  const userId = await addedThrough(app, "/admin/users", () =>
    app.submit(
      "/admin/users/new",
      { adminLevel: "manager", username: "sam" },
      "/admin/users",
    ),
  );
  const newsId = await addedThrough(app, "/admin/site/news", () =>
    app.submit(
      "/admin/site/news/new",
      { name: "Launch Day" },
      "/admin/site/news",
    ),
  );

  const options = `/attributes/${attributeId}/options/${optionId}`;
  const answers = `/questions/${questionId}/answers/${answerId}`;
  const links = `/api/admin/external-sources/${sourceId}/links`;
  const rows: Doomed[] = [
    both(
      "Big Show",
      `/admin/listing/${listing.id}/delete`,
      `/api/admin/listings/${listing.id}`,
      "Listing name",
    ),
    both(
      "Summer Club",
      `/admin/groups/${groupId}/delete`,
      `/api/admin/groups/${groupId}`,
      "Group name",
    ),
    both(
      "Size",
      `/admin/attributes/${attributeId}/delete`,
      `/api/admin/attributes/${attributeId}`,
      "Attribute name",
    ),
    both(
      "Large",
      `/admin${options}/delete`,
      `/api/admin${options}`,
      "Option text",
    ),
    both(
      "Diet?",
      `/admin/questions/${questionId}/delete`,
      `/api/admin/questions/${questionId}`,
      "Question text",
      "Question name",
    ),
    both(
      "Vegan",
      `/admin${answers}/delete`,
      `/api/admin${answers}`,
      "Answer text",
    ),
    both(
      "About Us",
      `/admin/site/pages/${pageId}/delete`,
      `/api/admin/site-pages/${pageId}`,
      "Page name",
    ),
    both(
      "/old-page",
      `/admin/redirects/${redirectId}/delete`,
      `/api/admin/redirects/${redirectId}`,
      "From page",
      "Redirect name",
    ),
    both(
      "VIP",
      `/admin/settings/statuses/${statusId}/delete`,
      `/api/admin/attendee-statuses/${statusId}`,
      "Name",
      "Status name",
    ),
    both(
      "Winter Break",
      `/admin/holidays/${holidayId}/delete`,
      `/api/admin/holidays/${holidayId}`,
      "Holiday name",
    ),
    {
      api: {
        label: "Source name",
        path: `/api/admin/external-sources/${sourceId}`,
      },
      keptAt: `/api/admin/external-sources/${sourceId}`,
      name: "Carrier",
    },
    {
      api: { label: "Link reference", path: `${links}/${linkId}` },
      keptAt: links,
      name: "INV-1",
    },
    {
      name: "Ann Lee",
      page: {
        label: "Attendee name",
        path: `/admin/attendees/${attendeeId}/delete`,
      },
    },
    {
      name: "Robot key",
      page: { label: "API key name", path: `/admin/api-keys/${keyId}/delete` },
    },
    {
      name: "sam",
      page: { label: "Username", path: `/admin/users/${userId}/delete` },
    },
    {
      name: "Launch Day",
      page: { label: "Post name", path: `/admin/site/news/${newsId}/delete` },
    },
  ];
  return { api, app, rows };
};

/** A problem when the record no longer shows: on its delete page, or at the
 * API address that lists it. */
const keptProblems = async (
  { api, app }: Shop,
  row: Doomed,
): Promise<string[]> => {
  const text =
    row.keptAt === undefined
      ? pageText((await app.get(row.page!.path)).html)
      : JSON.stringify((await api.get(row.keptAt)).body);
  return text.includes(row.name) ? [] : [`${row.name} is gone`];
};

/** What went wrong when the owner sends the delete page a wrong name. */
const pageProblems = async (
  shop: Shop,
  row: Doomed & { page: Delete },
): Promise<string[]> => {
  const { app } = shop;
  const sent = await app.submit(row.page.path, { confirmIdentifier: WRONG });
  if (sent.status !== 302 || sent.location?.split("?")[0] !== row.page.path) {
    return [`${row.page.path} answered ${sent.status} to ${sent.location}`];
  }
  const shown = pageText((await app.get(sent.location)).html);
  const said = shown.includes(pageMessage(row.page.label))
    ? []
    : [`${row.page.path} did not say: ${pageMessage(row.page.label)}`];
  return [...said, ...(await keptProblems(shop, row))];
};

/** What went wrong when the API is sent a delete with a wrong name. */
const apiProblems = async (
  shop: Shop,
  row: Doomed & { api: Delete },
): Promise<string[]> => {
  // single-assignment-ignore: an API DELETE request, not a Map
  const answer = await shop.api.delete(row.api.path, {
    confirm_identifier: WRONG,
  });
  const expected = { error: apiMessage(row.api.label) };
  const said =
    answer.status === 400 &&
    JSON.stringify(answer.body) === JSON.stringify(expected)
      ? []
      : [
          `${row.api.path} answered ${answer.status}: ${JSON.stringify(answer.body)}`,
        ];
  return [...said, ...(await keptProblems(shop, row))];
};

/** Every problem that `check` finds, one row after another. */
const problemsInTurn = <Row>(
  rows: Row[],
  check: (row: Row) => Promise<string[]>,
): Promise<string[]> =>
  rows.reduce<Promise<string[]>>(
    async (found, row) => [...(await found), ...(await check(row))],
    Promise.resolve([]),
  );

const hasPage = (row: Doomed): row is Doomed & { page: Delete } =>
  row.page !== undefined;

const hasApi = (row: Doomed): row is Doomed & { api: Delete } =>
  row.api !== undefined;

describeWithEnv("a delete with the wrong name", { db: true }, () => {
  test("the delete page refuses it, says which name it wanted, and keeps the record", async () => {
    const shop = await seededShop();
    expect(
      await problemsInTurn(shop.rows.filter(hasPage), (row) =>
        pageProblems(shop, row),
      ),
    ).toEqual([]);
  });

  test("the admin API refuses it, says which name it wanted, and keeps the record", async () => {
    const shop = await seededShop();
    expect(
      await problemsInTurn(shop.rows.filter(hasApi), (row) =>
        apiProblems(shop, row),
      ),
    ).toEqual([]);
  });
});
