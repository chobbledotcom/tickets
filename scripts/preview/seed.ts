/**
 * Add the preview's example records. The owner login is the same login that
 * completed `/setup`. This command turns on every admin feature, then creates
 * the example group, listing, about page, public copy, images, customers, and
 * reviews. It creates each record only when no record with that name exists,
 * so a later deploy keeps the preview data.
 */

import * as v from "valibot";
import { compact, map, mapSequential, sameOrder } from "#fp";
import { ensureCategories } from "#scripts/preview/categories.ts";
import {
  loginWhenReady,
  type OwnerSiteStep,
} from "#scripts/preview/configure.ts";
import {
  PREVIEW_ATTENDEES,
  PREVIEW_GROUP,
  PREVIEW_IMAGES,
  PREVIEW_LISTINGS,
  PREVIEW_PAGE,
  PREVIEW_REVIEWS,
} from "#scripts/preview/fixtures.ts";
import {
  ensureRecords,
  type RootSeeder,
  rootSeeder,
} from "#scripts/preview/records.ts";
import { ensureServicing } from "#scripts/preview/servicing.ts";
import {
  csrfTokenOrNull,
  formEntriesOrNull,
  type SiteClient,
} from "#scripts/preview/site-client.ts";
import {
  andThen,
  catchResult,
  eachInOrder,
  namedStep,
  type Pace,
  poll,
} from "#scripts/preview/steps.ts";
import {
  ensureListingText,
  ensurePageText,
  setHomePage,
  setListingsPage,
} from "#scripts/preview/text.ts";
import { ensureWarehouse } from "#scripts/preview/warehouse.ts";
import {
  type AdminApiRequest,
  type AdminApiTransport,
  adminApiCustomRoute,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import type { ItemRefSchema } from "#shared/admin-api-item-links.ts";
import {
  ADMIN_API_RESOURCES,
  AttendeeRowSchema,
} from "#shared/admin-api-resources.ts";
import { ADMIN_FEATURES } from "#shared/admin-features.ts";
import { requireValue } from "#shared/required-value.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

type ItemRef = v.InferOutput<typeof ItemRefSchema>;

const FORM_ACCEPTED = 302;
const UPDATE_STATUS = 503;
const UPDATE_TEXT = "The site is being updated.";
/** Seven checks give six growing quiet gaps (10s through 60s = 210s) so a warm
 * edge isolate can go idle and drop `UPDATE_IN_PROGRESS` instead of being kept
 * awake by rapid polling. */
const MAX_UPDATE_ATTEMPTS = 7;

const ListingAttendeesSchema = v.object({
  attendees: v.array(AttendeeRowSchema),
});

const ContentPageRowSchema = v.looseObject({
  content: v.optional(v.string()),
  id: v.number(),
  name: v.string(),
});

/** True when the site still shows its update lock. An admin page can answer
 * 200 with the update page, so the text counts too. */
const updatingPage = (page: { status: number; html: string }): boolean =>
  page.status === UPDATE_STATUS || page.html.includes(UPDATE_TEXT);

/** The error for a write the update lock still refuses. */
const updateRefusal = (
  feature: string,
  page: { status: number; html: string },
): string =>
  page.html.includes(UPDATE_TEXT)
    ? `Enabling the ${feature} feature was refused. The site is being updated.`
    : `Enabling the ${feature} feature was refused. The site answered ${page.status}.`;

/** A transport that sends every write with the owner's session and CSRF token.
 * A list is a safe request, so it carries no token. */
const transportFor =
  (client: SiteClient, csrfToken: string): AdminApiTransport =>
  async (request: AdminApiRequest) => {
    const answer = await client.json(
      request.method,
      request.path,
      request.body,
      request.method === "GET" ? undefined : csrfToken,
    );
    return { data: answer.body, status: answer.status };
  };

/** Whether a feature form already carries `enabled=true`. */
const isAlreadyEnabled = (entries: readonly [string, string][]): boolean =>
  entries.some(([name, value]) => name === "enabled" && value === "true");

/** Poll an admin page until the update lock clears, leaving growing quiet gaps
 * so a warm edge isolate can recycle after `UPDATE_IN_PROGRESS` drops. */
const pollUntilWritable = <Answer extends { status: number; html: string }>(
  pace: Pace,
  read: () => Promise<Answer>,
): Promise<Answer> =>
  poll(
    { ...pace, attempts: Math.min(pace.attempts, MAX_UPDATE_ATTEMPTS) },
    read,
    (answer) => !updatingPage(answer),
    1,
    (delayMs, attempt) => delayMs * attempt,
  );

/** Turn on every admin feature, skipping any that are already on or in use.
 * Collects CSRF tokens seen on the feature forms so later API writes need no
 * extra page fetch. */
const enableFeatures = (
  client: SiteClient,
  pace: Pace,
): Promise<Result<(string | null)[]>> =>
  eachInOrder(ADMIN_FEATURES, async (feature) => {
    const path = `/admin/features/${feature.slug}`;
    const page = await pollUntilWritable(pace, () => client.get(path));
    if (updatingPage(page)) {
      return errorResult(updateRefusal(feature.slug, page));
    }
    const token = csrfTokenOrNull(page.html);
    const entries = formEntriesOrNull(page.html, path);
    if (entries === null || isAlreadyEnabled(entries)) return okResult(token);
    const sent = await pollUntilWritable(pace, () =>
      client.submitHtml(page.html, { enabled: "true" }, path),
    );
    return sent.status === FORM_ACCEPTED
      ? okResult(token)
      : errorResult(updateRefusal(feature.slug, sent));
  });

/** The report line of each ensured record. */
const linesOf = map((found: { line: string }) => found.line);

const itemLinkKey = (item: ItemRef): string =>
  `${item.item_type}:${item.item_id}`;

/** Ensure every preview image exists and links to its target records. */
const ensureImages = async (
  transport: AdminApiTransport,
  seed: RootSeeder,
  itemIds: { group: number; listing: number; page: number; stock_item: number },
): Promise<string[]> => {
  const ensured = await seed(
    ADMIN_API_RESOURCES.images,
    "name",
    ({ images }) => images,
    ({ image }) => image,
  ).many(
    PREVIEW_IMAGES.map(({ body }) => ({
      body,
      key: body.name,
      lines: {
        created: `Image ${body.name} created.`,
        kept: `Image ${body.name} kept.`,
      },
    })),
  );
  const imageEntries = PREVIEW_IMAGES.map((image, index) => ({
    found: ensured[index]!,
    image,
  }));
  return mapSequential(
    ({ found, image: { body, itemTypes } }: (typeof imageEntries)[number]) => {
      const items: ItemRef[] = itemTypes.map((item_type) => ({
        item_id: itemIds[item_type],
        item_type,
      }));
      if (
        !found.created &&
        sameOrder(found.row.items.map(itemLinkKey), items.map(itemLinkKey))
      ) {
        return Promise.resolve(found.line);
      }
      return namedStep(body.name, async () => {
        await adminApiWrite(
          transport,
          ADMIN_API_RESOURCES.images,
          "update",
          found.id,
          { items },
        );
        return `Image ${body.name} linked.`;
      });
    },
  )(imageEntries);
};

/** Put the listing on the about page, or keep the existing link. */
const linkListingToPage = async (
  client: SiteClient,
  pageId: number,
  listingId: number,
): Promise<string> => {
  const path = `/admin/site/pages/${pageId}/items`;
  const page = await client.get(path);
  if (
    page.html.includes(
      `/admin/site/pages/${pageId}/items/listing/${listingId}/remove`,
    )
  ) {
    return "Listing already linked to the about page.";
  }
  const sent = await client.submitHtml(
    page.html,
    { itemId: String(listingId), itemType: "listing" },
    path,
  );
  if (sent.status !== FORM_ACCEPTED) {
    throw new Error(
      `Linking the listing to the about page answered ${sent.status}.`,
    );
  }
  return "Listing linked to the about page.";
};

/** Ensure every preview customer is booked on the listing. */
const ensureAttendees = async (
  transport: AdminApiTransport,
  listingId: number,
): Promise<string[]> =>
  linesOf(
    await ensureRecords(
      "name",
      async () =>
        v.parse(
          ListingAttendeesSchema,
          await adminApiCustomRoute(
            transport,
            ADMIN_API_RESOURCES.listings,
            "attendees",
            listingId,
          ),
        ).attendees,
      PREVIEW_ATTENDEES.map((person) => ({
        create: async () =>
          (
            await adminApiWrite(
              transport,
              ADMIN_API_RESOURCES.attendees,
              "create",
              undefined,
              {
                email: person.email,
                lines: [{ listingId, quantity: 1 }],
                name: person.name,
              },
            )
          ).attendee,
        key: person.name,
        lines: {
          created: `Customer ${person.name} created.`,
          kept: `Customer ${person.name} kept.`,
        },
      })),
    ),
  );

/** Ensure every preview review exists and links to both listing and group. */
const ensureReviews = async (
  seed: RootSeeder,
  listingId: number,
  groupId: number,
): Promise<string[]> => {
  const items = [
    { item_id: listingId, item_type: "listing" as const },
    { item_id: groupId, item_type: "group" as const },
  ];
  const wanted = items.map(itemLinkKey);
  return linesOf(
    await seed(
      ADMIN_API_RESOURCES.reviews,
      "name",
      ({ reviews }) => reviews,
      ({ review }) => review,
    ).many(
      PREVIEW_REVIEWS.map((review) => ({
        body: { ...review, items },
        key: review.name,
        lines: {
          created: `Review ${review.name} created with both links.`,
          kept: `Review ${review.name} kept.`,
        },
      })),
      (created) => {
        const found = created.items.map(itemLinkKey);
        if (!wanted.every((link) => found.includes(link))) {
          throw new Error("The review answer did not keep both links.");
        }
      },
    ),
  );
};

/** Run the seed steps once the owner is signed in. */
const seedSignedIn = async (
  client: SiteClient,
  pace: Pace,
): Promise<Result<string[]>> => {
  const features = await enableFeatures(client, pace);
  if (!features.ok) return features;
  const csrfToken = v.parse(v.string(), compact(features.value)[0]);
  const transport = transportFor(client, csrfToken);
  const seed = rootSeeder(transport);
  const group = await seed(
    ADMIN_API_RESOURCES.groups,
    "name",
    ({ groups }) => groups,
    ({ group: created }) => created,
  ).one({
    body: PREVIEW_GROUP,
    key: PREVIEW_GROUP.name,
    lines: { created: "Group created.", kept: "Group kept." },
  });
  const ensuredListings = await seed(
    ADMIN_API_RESOURCES.listings,
    "name",
    ({ listings }) => listings,
    ({ listing: created }) => created,
  ).many(
    PREVIEW_LISTINGS.map((spec, index) => ({
      body: index === 0 ? { ...spec, group_ids: [group.id] } : spec,
      key: spec.name,
      lines: {
        created: `Listing ${spec.name} created.`,
        kept: `Listing ${spec.name} kept.`,
      },
    })),
  );
  const seededListings = PREVIEW_LISTINGS.map((spec, index) => ({
    ensured: requireValue(
      ensuredListings[index],
      `Missing ensured listing ${spec.name}`,
    ),
    spec,
  }));
  const listing = requireValue(
    seededListings[0],
    "Missing primary preview listing",
  ).ensured;
  const listingIdByName = new Map(
    seededListings.map(({ ensured, spec }) => [spec.name, ensured.id]),
  );
  const listingTexts = await mapSequential(
    ({ ensured, spec }: (typeof seededListings)[number]) =>
      ensureListingText(transport, ensured, spec),
  )(seededListings);
  const categories = await ensureCategories(transport, {
    groupId: group.id,
    listingId: listing.id,
  });
  const listingsPageLine = await setListingsPage(transport);
  const page = await seed(
    ADMIN_API_RESOURCES["site-pages"],
    "name",
    (answer) =>
      answer["site-pages"].map((row) => v.parse(ContentPageRowSchema, row)),
    ({ page: created }) => v.parse(ContentPageRowSchema, created),
  ).one({
    body: PREVIEW_PAGE,
    key: PREVIEW_PAGE.name,
    lines: { created: "About page created.", kept: "About page kept." },
  });
  const pageText = await ensurePageText(transport, page);
  const homeLine = await setHomePage(transport);
  const linked = await linkListingToPage(client, page.id, listing.id);
  const warehouse = await ensureWarehouse({
    listingIdByName,
    seed,
    transport,
  });
  const images = await ensureImages(transport, seed, {
    group: group.id,
    listing: listing.id,
    page: page.id,
    stock_item: warehouse.firstItemId,
  });
  const customers = await ensureAttendees(transport, listing.id);
  const reviews = await ensureReviews(seed, listing.id, group.id);
  const servicing = await ensureServicing({ client, listingIdByName });
  return okResult([
    `Enabled all ${ADMIN_FEATURES.length} features.`,
    group.line,
    ...linesOf(ensuredListings),
    ...listingTexts,
    ...categories,
    listingsPageLine,
    page.line,
    pageText,
    homeLine,
    linked,
    ...images,
    ...customers,
    ...reviews,
    ...warehouse.lines,
    ...servicing,
  ]);
};

/** Add the example records to a preview that is already set up. */
export const seedSite: OwnerSiteStep<string[]> = (client, owner, pace) =>
  andThen(loginWhenReady(client, owner, pace), () =>
    catchResult(seedSignedIn(client, pace)),
  );
