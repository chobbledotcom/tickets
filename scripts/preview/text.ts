/**
 * The preview's public text: the listing description and location, the about
 * page body, the fixed home page body, and the fixed listings page intro and
 * category menu mode. A later run updates any text that drifted and skips text
 * that already matches.
 */

import * as v from "valibot";
import {
  PREVIEW_HOME,
  PREVIEW_LISTINGS_PAGE,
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

const FixedPageAnswerSchema = v.object({
  page: v.looseObject({
    content: v.string(),
    listing_mode: v.optional(v.string()),
    public_listings_mode: v.optional(v.string()),
  }),
});

type FixedPageAnswer = v.InferOutput<typeof FixedPageAnswerSchema>["page"];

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

/** Ensure one seeded listing holds its current public description and location. */
export const ensureListingText = (
  transport: AdminApiTransport,
  listing: {
    created: boolean;
    id: number;
    row: Record<string, unknown>;
  },
  spec: {
    readonly description: string;
    readonly location: string;
    readonly name: string;
  },
): Promise<string> =>
  ensureRecordText(
    transport,
    ADMIN_API_RESOURCES.listings,
    {
      created: listing.created,
      id: listing.id,
      matches:
        listing.row.description === spec.description &&
        listing.row.location === spec.location,
    },
    {
      description: spec.description,
      location: spec.location,
    },
    `Listing ${spec.name}`,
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

/** Read one fixed site page and update it only when it drifted. */
const ensureFixedPage = async (
  transport: AdminApiTransport,
  config: {
    body: Record<string, string>;
    label: string;
    matches: (page: FixedPageAnswer) => boolean;
    name: "home" | "listings";
    readError: string;
    writeError: string;
  },
): Promise<string> => {
  const path = `/api/admin/site-pages/${config.name}`;
  const current = await transport({ method: "GET", path });
  if (current.status !== 200) {
    throw new Error(`${config.readError} answered ${current.status}.`);
  }
  const { page } = v.parse(FixedPageAnswerSchema, current.data);
  if (config.matches(page)) return `${config.label} kept.`;
  const sent = await transport({ body: config.body, method: "PUT", path });
  if (sent.status !== 200) {
    throw new Error(`${config.writeError} answered ${sent.status}.`);
  }
  return `${config.label} set.`;
};

/** Set the fixed home page's text, or keep the same text. */
export const setHomePage = (transport: AdminApiTransport): Promise<string> =>
  ensureFixedPage(transport, {
    body: { content: PREVIEW_HOME.content },
    label: "Home page text",
    matches: (page) => page.content === PREVIEW_HOME.content,
    name: "home",
    readError: "Reading the home page",
    writeError: "Setting the home page text",
  });

/** Set the public listings page if its text, cards, or menu differ. */
export const setListingsPage = (
  transport: AdminApiTransport,
): Promise<string> =>
  ensureFixedPage(transport, {
    body: PREVIEW_LISTINGS_PAGE,
    label: "Listings page",
    matches: (page) =>
      page.content === PREVIEW_LISTINGS_PAGE.content &&
      page.listing_mode === PREVIEW_LISTINGS_PAGE.listing_mode &&
      page.public_listings_mode === PREVIEW_LISTINGS_PAGE.public_listings_mode,
    name: "listings",
    readError: "Reading the listings page",
    writeError: "Setting the listings page",
  });
