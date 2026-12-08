/**
 * The preview's public text: the listing description and location, the about
 * page body, and the fixed home page body. A later run sets the text again so
 * a preview keeps the current copy.
 */

import * as v from "valibot";
import {
  PREVIEW_HOME,
  PREVIEW_LISTING,
  PREVIEW_PAGE,
} from "#scripts/preview/fixtures.ts";
import type { AdminApiTransport } from "#shared/admin-api-client.ts";
import { adminApiWrite } from "#shared/admin-api-client.ts";
import {
  ADMIN_API_RESOURCES,
  type AdminApiResource,
} from "#shared/admin-api-resources.ts";

/** Update one record's text, then name its output line. */
const setRecordText = async (
  transport: AdminApiTransport,
  entry: AdminApiResource,
  id: number,
  body: unknown,
  line: string,
): Promise<string> => {
  await adminApiWrite(transport, entry, "update", id, body);
  return line;
};

/** Set the listing's public text. */
const setListingText = (
  transport: AdminApiTransport,
  listingId: number,
): Promise<string> =>
  setRecordText(
    transport,
    ADMIN_API_RESOURCES.listings,
    listingId,
    {
      description: PREVIEW_LISTING.description,
      location: PREVIEW_LISTING.location,
    },
    "Listing text set.",
  );

/** Set the about page's text. */
const setPageText = (
  transport: AdminApiTransport,
  pageId: number,
): Promise<string> =>
  setRecordText(
    transport,
    ADMIN_API_RESOURCES["site-pages"],
    pageId,
    { content: PREVIEW_PAGE.content },
    "About page text set.",
  );

/** Set the fixed home page's text, or keep the same text. */
const setHomePage = async (transport: AdminApiTransport): Promise<string> => {
  const path = "/api/admin/site-pages/home";
  const current = await transport({ method: "GET", path });
  if (current.status !== 200) {
    throw new Error(`Reading the home page answered ${current.status}.`);
  }
  const content = v.parse(
    v.object({ page: v.object({ content: v.string() }) }),
    current.data,
  ).page.content;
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

export type PreviewTextLines = {
  home: string;
  listing: string;
  page: string;
};

/** Set every public text block, in the order the seed reports them. */
export const previewText = async (
  transport: AdminApiTransport,
  listingId: number,
  pageId: number,
): Promise<PreviewTextLines> => ({
  home: await setHomePage(transport),
  listing: await setListingText(transport, listingId),
  page: await setPageText(transport, pageId),
});
