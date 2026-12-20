/**
 * How a shop makes each kind of record that has pages, and where those
 * pages are.
 */

import {
  PREVIEW_GROUP,
  PREVIEW_LISTING,
  PREVIEW_PAGE,
} from "#scripts/preview/fixtures.ts";
import type { Pages } from "#test/blackbox/contracts/record-labels-faces.ts";
import {
  addGroup,
  addImage,
  addListing,
  type Shop,
} from "#test/blackbox/seed.ts";
import { followed } from "#test/blackbox/settings.ts";
import {
  addThroughForm,
  seedAnswer,
  seedApiKey,
  seedAttribute,
  seedAttributeOption,
  seedHoliday,
  seedLogisticsAgent,
  seedModifier,
  seedNews,
  seedQuestion,
  seedRedirect,
  seedReview,
  seedSitePage,
  seedStatus,
  seedUser,
} from "#test/blackbox/shop-subjects.ts";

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

/** How the shop makes each record, and where its pages are. */
export const SUBJECTS: Record<string, (shop: Shop) => Promise<Pages>> = {
  answer: async ({ api }) => {
    const question = await seedQuestion(api, "Diet?");
    const answer = await seedAnswer(api, question, "Vegan");
    return { delete: `/admin/questions/${question}/answers/${answer}/delete` };
  },
  apiKey: async ({ app }) => ({
    delete: `/admin/api-keys/${await seedApiKey(app, "Robot key")}/delete`,
    list: "/admin/api-keys",
  }),
  attribute: async ({ api }) =>
    under("/admin/attributes", await seedAttribute(api, "Size")),
  attributeOption: async ({ api }) => {
    const attribute = await seedAttribute(api, "Size");
    const option = await seedAttributeOption(api, attribute, "Large");
    return {
      delete: `/admin/attributes/${attribute}/options/${option}/delete`,
    };
  },
  builtSite: async ({ app }) =>
    under(
      "/admin/built-sites",
      await addThroughForm(app, "/admin/built-sites", {
        dbToken: "token",
        dbUrl: "libsql://demo.example",
        hostingId: "demo",
        name: "Demo Shop",
        siteUrl: "https://demo.example",
      }),
    ),
  emailTemplate: async ({ app }) => {
    const saved = await app.submit(
      "/admin/emails",
      { body: "Body", subject: "Hello" },
      "/admin/emails/templates",
    );
    const page = await followed(app, saved);
    const id = page.html.match(/templates\/(\d+)\/delete/)?.[1];
    return {
      delete: `/admin/emails/templates/${id}/delete`,
      list: "/admin/emails",
    };
  },
  group: async ({ api }) =>
    under("/admin/groups", await addGroup(api, PREVIEW_GROUP.name)),
  holiday: async ({ api }) =>
    underWithoutNew("/admin/holidays", await seedHoliday(api, "Winter Break")),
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
  logisticsAgent: async ({ app }) =>
    underWithoutNew(
      "/admin/logistics",
      await seedLogisticsAgent(app, "Van Dan"),
    ),
  modifier: async ({ app }) =>
    under("/admin/modifiers", await seedModifier(app, "Early bird")),
  news: async ({ app }) =>
    under("/admin/site/news", await seedNews(app, "Launch Day")),
  question: async ({ api }) =>
    under("/admin/questions", await seedQuestion(api, "Diet?")),
  redirect: async ({ api }) => {
    const id = await seedRedirect(api, "/old-page", "/new-page");
    return {
      delete: `/admin/redirects/${id}/delete`,
      list: "/admin/redirects",
      new: "/admin/redirects/new",
    };
  },
  review: async ({ api }) =>
    under("/admin/site/reviews", await seedReview(api)),
  sitePage: async ({ api }) =>
    under(
      "/admin/site/pages",
      await seedSitePage(api, PREVIEW_PAGE.name, PREVIEW_PAGE.slug),
    ),
  status: async ({ api }) =>
    underWithoutNew("/admin/settings/statuses", await seedStatus(api, "VIP")),
  user: async ({ app }) =>
    under("/admin/users", await seedUser(app, "sam", "manager")),
};
