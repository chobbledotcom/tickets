/**
 * Add the preview's example records. The owner login is the same login that
 * completed `/setup`. This command turns on every admin feature, then creates
 * one group, one listing in that group, and one review linked to both. It
 * creates a record only when no record with that name exists, so a later
 * deploy keeps the preview data.
 *
 * The names and values match the record-label fixture in
 * `test/blackbox/record-labels-subjects.ts`.
 */

import * as v from "valibot";
import { requiredMapValue } from "#fp";
import { loginWhenReady, type Owner } from "#scripts/preview/configure.ts";
import {
  PREVIEW_ATTENDEES,
  PREVIEW_GROUP,
  PREVIEW_HOME,
  PREVIEW_LISTING,
  PREVIEW_PAGE,
  PREVIEW_REVIEWS,
} from "#scripts/preview/fixtures.ts";
import type { SiteClient } from "#scripts/preview/site-client.ts";
import {
  andThen,
  eachInOrder,
  type Pace,
  poll,
} from "#scripts/preview/steps.ts";
import {
  type AdminApiRequest,
  type AdminApiTransport,
  adminApiCustomRoute,
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import {
  ADMIN_API_RESOURCES,
  type AdminApiResource,
} from "#shared/admin-api-resources.ts";
import type { CreateReviewBody } from "#shared/admin-api-reviews.ts";
import { ADMIN_FEATURES } from "#shared/admin-features.ts";
import { errorMessage } from "#shared/error-message.ts";
import type { CreateListingBody } from "#shared/records/listing-body.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

const CSRF_PAGE = "/admin/features/site";

/** The page a form submission lands on after it succeeds. */
const FORM_ACCEPTED = 302;

/** The page that answers while the site's update lock is up. */
const UPDATE_STATUS = 503;
const UPDATE_TEXT = "The site is being updated.";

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

/** Turn on every admin feature. A feature that a saved record uses shows no
 * switch; it is already on. A feature write waits out the site's update lock. */
const enableFeatures = (
  client: SiteClient,
  pace: Pace,
): Promise<Result<string[]>> =>
  eachInOrder(ADMIN_FEATURES, async (feature) => {
    const path = `/admin/features/${feature.slug}`;
    const page = await poll(
      pace,
      () => client.get(path),
      (answer) => !updatingPage(answer),
    );
    if (updatingPage(page)) {
      return errorResult(updateRefusal(feature.slug, page));
    }
    if (!page.html.includes(`action="${path}"`)) return okResult(feature.slug);
    const sent = await poll(
      pace,
      () => client.submit(path, { enabled: "true" }),
      (answer) => !updatingPage(answer),
    );
    return sent.status === FORM_ACCEPTED
      ? okResult(feature.slug)
      : errorResult(updateRefusal(feature.slug, sent));
  });

type Found = { id: number; line: string };
type NamedRow = { id: number; name: string };
type SeedLines = { created: string; kept: string };

/** The value under a key that the answer must carry. */
const atKey = <Value>(record: Record<string, Value>, key: string): Value =>
  requiredMapValue(new Map(Object.entries(record)), key);

/** The named rows in one list answer. */
const namedRows = (answer: unknown, key: string): NamedRow[] =>
  atKey(
    v.parse(
      v.object({
        [key]: v.array(v.object({ id: v.number(), name: v.string() })),
      }),
      answer,
    ),
    key,
  );

/** The id in one create answer. */
const createdId = (answer: unknown, key: string): number =>
  atKey(v.parse(v.object({ [key]: v.object({ id: v.number() }) }), answer), key)
    .id;

/** Keep the row with this name, or create it. A caller that needs a check on
 * a new row gives `verify`; it throws when the answer is wrong. */
const keepOrCreate = async (
  list: () => Promise<unknown>,
  create: () => Promise<unknown>,
  listKey: string,
  rowKey: string,
  name: string,
  lines: SeedLines,
  verify: (answer: unknown) => void = () => {},
): Promise<Found> => {
  try {
    const existing = namedRows(await list(), listKey).find(
      (row) => row.name === name,
    );
    if (existing !== undefined) {
      return { id: existing.id, line: lines.kept };
    }
    const answer = await create();
    verify(answer);
    return { id: createdId(answer, rowKey), line: lines.created };
  } catch (error) {
    throw new Error(`${name}: ${errorMessage(error)}`);
  }
};

/** Keep a root record with this name, or create it. */
const ensureRoot = (
  transport: AdminApiTransport,
  entry: AdminApiResource & { readonly listSchema: v.GenericSchema },
  body: unknown,
  name: string,
  lines: SeedLines,
): Promise<Found> =>
  keepOrCreate(
    () => adminApiList(transport, entry),
    () => adminApiWrite(transport, entry, "create", undefined, body),
    entry.path,
    entry.label.toLowerCase(),
    name,
    lines,
  );

/** Keep the group with this name, or create it. */
const ensureGroup = (transport: AdminApiTransport): Promise<Found> =>
  ensureRoot(
    transport,
    ADMIN_API_RESOURCES.groups,
    PREVIEW_GROUP,
    PREVIEW_GROUP.name,
    { created: "Group created.", kept: "Group kept." },
  );

/** Build the one listing that the first slice puts in the group. */
const listingBody = (groupId: number): CreateListingBody => ({
  ...PREVIEW_LISTING,
  group_ids: [groupId],
});

/** Keep the listing with this name, or create it in the group. */
const ensureListing = (
  transport: AdminApiTransport,
  groupId: number,
): Promise<Found> =>
  ensureRoot(
    transport,
    ADMIN_API_RESOURCES.listings,
    listingBody(groupId),
    PREVIEW_LISTING.name,
    {
      created: "Listing created in the group.",
      kept: "Listing kept.",
    },
  );

/** Keep the about page with this name, or create it. */
const ensurePage = (transport: AdminApiTransport): Promise<Found> =>
  ensureRoot(
    transport,
    ADMIN_API_RESOURCES["site-pages"],
    PREVIEW_PAGE,
    PREVIEW_PAGE.name,
    { created: "About page created.", kept: "About page kept." },
  );

/** Update one record's text, then name its output line. */
const setRecordText = async (
  transport: AdminApiTransport,
  entry: AdminApiResource,
  id: number,
  body: unknown,
  line: string,
): Promise<{ line: string }> => {
  await adminApiWrite(transport, entry, "update", id, body);
  return { line };
};

/** Set the listing's public text, which a later run keeps current. */
const setListingText = (
  transport: AdminApiTransport,
  listingId: number,
): Promise<{ line: string }> =>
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

/** Set the about page's text, which a later run keeps current. */
const setPageText = (
  transport: AdminApiTransport,
  pageId: number,
): Promise<{ line: string }> =>
  setRecordText(
    transport,
    ADMIN_API_RESOURCES["site-pages"],
    pageId,
    { content: PREVIEW_PAGE.content },
    "About page text set.",
  );

/** Set the fixed home page's text, or keep the same text. */
const setHomePage = async (
  transport: AdminApiTransport,
): Promise<{ line: string }> => {
  const path = "/api/admin/site-pages/home";
  const current = await transport({ method: "GET", path });
  if (current.status !== 200) {
    throw new Error(`Reading the home page answered ${current.status}.`);
  }
  const content = v.parse(
    v.object({ page: v.object({ content: v.string() }) }),
    current.data,
  ).page.content;
  if (content === PREVIEW_HOME.content) {
    return { line: "Home page text kept." };
  }
  const sent = await transport({
    body: { content: PREVIEW_HOME.content },
    method: "PUT",
    path,
  });
  if (sent.status !== 200) {
    throw new Error(`Setting the home page text answered ${sent.status}.`);
  }
  return { line: "Home page text set." };
};

/** Whether the page's item panel already lists the listing. */
const pageListsListing = (
  html: string,
  pageId: number,
  listingId: number,
): boolean =>
  html.includes(
    `/admin/site/pages/${pageId}/items/listing/${listingId}/remove`,
  );

/** Put the listing on the about page, or keep the existing link. */
const linkListingToPage = async (
  client: SiteClient,
  pageId: number,
  listingId: number,
): Promise<{ line: string }> => {
  const path = `/admin/site/pages/${pageId}/items`;
  const page = await client.get(path);
  if (pageListsListing(page.html, pageId, listingId)) {
    return { line: "Listing already linked to the about page." };
  }
  const sent = await client.submit(path, {
    itemId: String(listingId),
    itemType: "listing",
  });
  if (sent.status !== FORM_ACCEPTED) {
    throw new Error(
      `Linking the listing to the about page answered ${sent.status}.`,
    );
  }
  return { line: "Listing linked to the about page." };
};

/** The listing's customers as the admin API answers with them. */
const listingAttendees = (
  transport: AdminApiTransport,
  listingId: number,
): Promise<unknown> =>
  adminApiCustomRoute(
    transport,
    ADMIN_API_RESOURCES.listings,
    "attendees",
    listingId,
  );

/** Keep the customer with this name, or book them on the listing. */
const ensureAttendee = (
  transport: AdminApiTransport,
  listingId: number,
  person: (typeof PREVIEW_ATTENDEES)[number],
): Promise<Found> =>
  keepOrCreate(
    () => listingAttendees(transport, listingId),
    () =>
      adminApiWrite(
        transport,
        ADMIN_API_RESOURCES.attendees,
        "create",
        undefined,
        {
          email: person.email,
          lines: [{ listingId, quantity: 1 }],
          name: person.name,
        },
      ),
    "attendees",
    "attendee",
    person.name,
    {
      created: `Customer ${person.name} created.`,
      kept: `Customer ${person.name} kept.`,
    },
  );

/** Build the review that links the listing and the group. */
const reviewBody = (
  review: (typeof PREVIEW_REVIEWS)[number],
  listingId: number,
  groupId: number,
): CreateReviewBody => ({
  ...review,
  items: [
    { item_id: listingId, item_type: "listing" },
    { item_id: groupId, item_type: "group" },
  ],
});

/** The links of one review answer, as `type:id` text. */
const reviewLinks = (answer: unknown): string[] =>
  v
    .parse(
      v.object({
        review: v.object({
          items: v.array(
            v.object({
              item_id: v.number(),
              item_type: v.string(),
            }),
          ),
        }),
      }),
      answer,
    )
    .review.items.map((item) => `${item.item_type}:${item.item_id}`);

/** Keep the review with this name, or create it with both links. */
const ensureReview = (
  transport: AdminApiTransport,
  listingId: number,
  groupId: number,
  review: (typeof PREVIEW_REVIEWS)[number],
): Promise<Found> => {
  const wanted = [`listing:${listingId}`, `group:${groupId}`];
  return keepOrCreate(
    () => adminApiList(transport, ADMIN_API_RESOURCES.reviews),
    () =>
      adminApiWrite(
        transport,
        ADMIN_API_RESOURCES.reviews,
        "create",
        undefined,
        reviewBody(review, listingId, groupId),
      ),
    "reviews",
    "review",
    review.name,
    {
      created: `Review ${review.name} created with both links.`,
      kept: `Review ${review.name} kept.`,
    },
    (answer) => {
      const found = reviewLinks(answer);
      if (!wanted.every((link) => found.includes(link))) {
        throw new Error("The review answer did not keep both links.");
      }
    },
  );
};

/** Keep every record in order. A failure throws and the caller reports it. */
const allInOrder = async <Item>(
  items: readonly Item[],
  step: (item: Item) => Promise<Found>,
): Promise<Found[]> =>
  items.reduce<Promise<Found[]>>(
    async (previous, item) => [...(await previous), await step(item)],
    Promise.resolve([]),
  );

/** Add the example records to a preview that is already set up. */
export const seedSite = (
  client: SiteClient,
  owner: Owner,
  pace: Pace,
): Promise<Result<string[]>> =>
  andThen(loginWhenReady(client, owner, pace), async () => {
    try {
      const features = await enableFeatures(client, pace);
      if (!features.ok) return features;
      const csrfToken = await client.csrfToken(CSRF_PAGE);
      const transport = transportFor(client, csrfToken);
      const group = await ensureGroup(transport);
      const listing = await ensureListing(transport, group.id);
      const listingText = await setListingText(transport, listing.id);
      const page = await ensurePage(transport);
      const pageText = await setPageText(transport, page.id);
      const home = await setHomePage(transport);
      const linked = await linkListingToPage(client, page.id, listing.id);
      const customers = await allInOrder(PREVIEW_ATTENDEES, (person) =>
        ensureAttendee(transport, listing.id, person),
      );
      const reviews = await allInOrder(PREVIEW_REVIEWS, (review) =>
        ensureReview(transport, listing.id, group.id, review),
      );
      return okResult([
        `Enabled all ${ADMIN_FEATURES.length} features.`,
        group.line,
        listing.line,
        listingText.line,
        page.line,
        pageText.line,
        home.line,
        linked.line,
        ...customers.map((found) => found.line),
        ...reviews.map((found) => found.line),
      ]);
    } catch (error) {
      return errorResult(errorMessage(error));
    }
  });
