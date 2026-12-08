/**
 * The preview's public text: the listing description and location, the about
 * page body, and the fixed home page body. A later run updates any text that
 * drifted and skips text that already matches.
 */

import * as v from "valibot";
import {
  PREVIEW_HOME,
  PREVIEW_LISTING,
  PREVIEW_PAGE,
} from "#scripts/preview/fixtures.ts";
import {
  type AdminApiTransport,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import {
  ADMIN_API_RESOURCES,
  type AdminApiResource,
} from "#shared/admin-api-resources.ts";

const HomePageAnswerSchema = v.object({
  page: v.looseObject({ content: v.string() }),
});

/** Update a record's text when an existing row drifted; skip fresh or matching rows. */
const ensureRecordText = async <Entry extends AdminApiResource>(
  transport: AdminApiTransport,
  entry: Entry,
  state: { created: boolean; id: number; matches: boolean },
  body: Parameters<typeof adminApiWrite<Entry, "update">>[4],
  label: string,
): Promise<string> => {
  if (state.created) return `${label} text set.`;
  if (state.matches) return `${label} text kept.`;
  await adminApiWrite(transport, entry, "update", state.id, body);
  return `${label} text set.`;
};

/** Ensure the listing holds the current public description and location. */
export const ensureListingText = (
  transport: AdminApiTransport,
  listing: {
    created: boolean;
    id: number;
    row: Record<string, unknown>;
  },
): Promise<string> =>
  ensureRecordText(
    transport,
    ADMIN_API_RESOURCES.listings,
    {
      created: listing.created,
      id: listing.id,
      matches:
        listing.row.description === PREVIEW_LISTING.description &&
        listing.row.location === PREVIEW_LISTING.location,
    },
    {
      description: PREVIEW_LISTING.description,
      location: PREVIEW_LISTING.location,
    },
    "Listing",
  );

/** Ensure the about page holds the current public body. */
export const ensurePageText = (
  transport: AdminApiTransport,
  page: {
    created: boolean;
    id: number;
    row: { content?: string | undefined };
  },
): Promise<string> =>
  ensureRecordText(
    transport,
    ADMIN_API_RESOURCES["site-pages"],
    {
      created: page.created,
      id: page.id,
      matches: page.row.content === PREVIEW_PAGE.content,
    },
    { content: PREVIEW_PAGE.content },
    "About page",
  );

/** Set the fixed home page's text, or keep the same text. */
export const setHomePage = async (
  transport: AdminApiTransport,
): Promise<string> => {
  const path = "/api/admin/site-pages/home";
  const current = await transport({ method: "GET", path });
  if (current.status !== 200) {
    throw new Error(`Reading the home page answered ${current.status}.`);
  }
  const { content } = v.parse(HomePageAnswerSchema, current.data).page;
  if (content === PREVIEW_HOME.content) return "Home page text kept.";
  const sent = await transport({
    body: { content: PREVIEW_HOME.content },
    method: "PUT",
    path,
  });
  if (sent.status !== 200) {
    throw new Error(`Setting the home page text answered ${sent.status}.`);
  }
  return "Home page text set.";
};
