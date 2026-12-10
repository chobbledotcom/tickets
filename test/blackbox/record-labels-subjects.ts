/**
 * How a shop makes each kind of record that has pages, and where those
 * pages are.
 */

import { assert } from "@std/assert";
import {
  PREVIEW_GROUP,
  PREVIEW_LISTING,
  PREVIEW_PAGE,
  PREVIEW_REVIEW,
} from "#scripts/preview/fixtures.ts";
import type { Api } from "#test/blackbox/api.ts";
import type { Pages, Shop } from "#test/blackbox/record-labels-faces.ts";
import {
  addedThrough,
  addGroup,
  addImage,
  addListing,
  childId,
  createdId,
  openApi,
} from "#test/blackbox/seed.ts";

/** Add a record through the form of its create page, and give its number. */
const addThroughForm = (
  { app }: Shop,
  list: string,
  fields: Record<string, string>,
): Promise<number> =>
  addedThrough(app, list, () => app.submit(`${list}/new`, fields, list));

/** A record that the shop adds through its create page. */
const formRecord =
  (base: string, fields: Record<string, string>) =>
  async (shop: Shop): Promise<Pages> =>
    under(base, await addThroughForm(shop, base, fields));

/** A record that the shop adds through the API, with a create page. */
const apiRecord =
  (base: string, api: string, key: string, body: unknown) =>
  async (shop: Shop): Promise<Pages> =>
    under(base, await createdId(shop.api, api, key, body));

/** A record that the shop adds through the API, with no create page. */
const apiRecordWithoutNew =
  (base: string, api: string, key: string, body: unknown) =>
  async (shop: Shop): Promise<Pages> =>
    underWithoutNew(base, await createdId(shop.api, api, key, body));

/** The pages of a record with a create page and an Actions tab. */
const under = (base: string, id: number): Pages => ({
  actions: `${base}/${id}/actions`,
  delete: `${base}/${id}/delete`,
  list: base,
  new: `${base}/new`,
});

/** The pages of a record with no create page and an Actions tab. */
const underWithoutNew = (base: string, id: number): Pages => ({
  actions: `${base}/${id}/actions`,
  delete: `${base}/${id}/delete`,
  list: base,
});

const makeAttribute = (api: Api): Promise<number> =>
  createdId(api, "/api/admin/attributes", "attribute", { name: "Size" });

const makeQuestion = (api: Api): Promise<number> =>
  createdId(api, "/api/admin/questions", "question", {
    display_type: "radio",
    text: "Diet?",
  });

/** How the shop makes each record, and where its pages are. */
export const SUBJECTS: Record<string, (shop: Shop) => Promise<Pages>> = {
  answer: async ({ api }) => {
    const question = await makeQuestion(api);
    const path = `/api/admin/questions/${question}/answers`;
    const answer = await childId(api, path, "question", "answers", {
      text: "Vegan",
    });
    return { delete: `/admin/questions/${question}/answers/${answer}/delete` };
  },
  apiKey: async ({ app }) => {
    const id = await addedThrough(app, "/admin/api-keys", () =>
      openApi(app, "Robot key"),
    );
    return { delete: `/admin/api-keys/${id}/delete`, list: "/admin/api-keys" };
  },
  attribute: async ({ api }) =>
    under("/admin/attributes", await makeAttribute(api)),
  attributeOption: async ({ api }) => {
    const attribute = await makeAttribute(api);
    const path = `/api/admin/attributes/${attribute}/options`;
    const option = await childId(api, path, "attribute", "options", {
      text: "Large",
    });
    return {
      delete: `/admin/attributes/${attribute}/options/${option}/delete`,
    };
  },
  builtSite: formRecord("/admin/built-sites", {
    dbToken: "token",
    dbUrl: "libsql://demo.example",
    hostingId: "demo",
    name: "Demo Shop",
    siteUrl: "https://demo.example",
  }),
  emailTemplate: async ({ app }) => {
    const saved = await app.submit(
      "/admin/emails",
      { body: "Body", subject: "Hello" },
      "/admin/emails/templates",
    );
    const page = await app.get(saved.location!);
    const id = page.html.match(/templates\/(\d+)\/delete/)?.[1];
    return {
      delete: `/admin/emails/templates/${id}/delete`,
      list: "/admin/emails",
    };
  },
  group: async ({ api }) =>
    under("/admin/groups", await addGroup(api, PREVIEW_GROUP.name)),
  holiday: apiRecordWithoutNew(
    "/admin/holidays",
    "/api/admin/holidays",
    "holiday",
    {
      end_date: "2030-12-26",
      name: "Winter Break",
      start_date: "2030-12-25",
    },
  ),
  image: async ({ api }) => {
    const listing = await addListing(api, {
      max_attendees: 5,
      name: "Poster Show",
    });
    const id = await addImage(api, "Poster", {
      item_id: listing.id,
      item_type: "listing",
    });
    return { delete: `/admin/images/${id}/delete`, list: "/admin/images" };
  },
  listing: async ({ api }) => {
    const listing = await addListing(api, {
      max_attendees: PREVIEW_LISTING.max_attendees,
      name: PREVIEW_LISTING.name,
    });
    return {
      delete: `/admin/listing/${listing.id}/delete`,
      list: "/admin/listings",
    };
  },
  logisticsAgent: async ({ app }) => {
    const page = "/admin/settings?theme=bookings";
    const linkedIds = async (): Promise<Set<number>> => {
      const html = (await app.get(page)).html;
      return new Set(
        [...html.matchAll(/href="\/admin\/logistics\/(\d+)[/"]/g)].map(
          (found) => Number(found[1]),
        ),
      );
    };
    const before = await linkedIds();
    await app.submit(page, { name: "Van Dan" }, "/admin/logistics");
    const added = [...(await linkedIds())].filter((id) => !before.has(id));
    assert(added.length === 1, "The Logistics page shows no one new agent.");
    const id = added[0]!;
    return {
      actions: `/admin/logistics/${id}/actions`,
      delete: `/admin/logistics/${id}/delete`,
      list: page,
    };
  },
  modifier: formRecord("/admin/modifiers", {
    calcValue: "10",
    name: "Early bird",
  }),
  news: formRecord("/admin/site/news", { name: "Launch Day" }),
  question: async ({ api }) =>
    under("/admin/questions", await makeQuestion(api)),
  redirect: async ({ api }) => {
    const id = await createdId(api, "/api/admin/redirects", "redirect", {
      from_path: "/old-page",
      to_url: "/new-page",
    });
    return {
      delete: `/admin/redirects/${id}/delete`,
      list: "/admin/redirects",
      new: "/admin/redirects/new",
    };
  },
  review: formRecord("/admin/site/reviews", {
    date: PREVIEW_REVIEW.date,
    name: PREVIEW_REVIEW.name,
    rating: String(PREVIEW_REVIEW.rating),
    text: PREVIEW_REVIEW.text,
    url: PREVIEW_REVIEW.url,
  }),
  sitePage: apiRecord("/admin/site/pages", "/api/admin/site-pages", "page", {
    name: PREVIEW_PAGE.name,
    slug: PREVIEW_PAGE.slug,
  }),
  status: apiRecordWithoutNew(
    "/admin/settings/statuses",
    "/api/admin/attendee-statuses",
    "status",
    {
      name: "VIP",
    },
  ),
  user: formRecord("/admin/users", {
    adminLevel: "manager",
    username: "sam",
  }),
};
