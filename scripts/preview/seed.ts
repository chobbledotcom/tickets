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
  PREVIEW_GROUP,
  PREVIEW_LISTING,
  PREVIEW_REVIEW,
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
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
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
  lines: { created: string; kept: string },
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

/** Keep the group with this name, or create it. */
const ensureGroup = (transport: AdminApiTransport): Promise<Found> =>
  keepOrCreate(
    () => adminApiList(transport, ADMIN_API_RESOURCES.groups),
    () =>
      adminApiWrite(
        transport,
        ADMIN_API_RESOURCES.groups,
        "create",
        undefined,
        PREVIEW_GROUP,
      ),
    "groups",
    "group",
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
  keepOrCreate(
    () => adminApiList(transport, ADMIN_API_RESOURCES.listings),
    () =>
      adminApiWrite(
        transport,
        ADMIN_API_RESOURCES.listings,
        "create",
        undefined,
        listingBody(groupId),
      ),
    "listings",
    "listing",
    PREVIEW_LISTING.name,
    {
      created: "Listing created in the group.",
      kept: "Listing kept.",
    },
  );

/** Build the one review that links the listing and the group. */
const reviewBody = (listingId: number, groupId: number): CreateReviewBody => ({
  ...PREVIEW_REVIEW,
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
        reviewBody(listingId, groupId),
      ),
    "reviews",
    "review",
    PREVIEW_REVIEW.name,
    {
      created: "Review created with both links.",
      kept: "Review kept.",
    },
    (answer) => {
      const found = reviewLinks(answer);
      if (!wanted.every((link) => found.includes(link))) {
        throw new Error("The review answer did not keep both links.");
      }
    },
  );
};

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
      const review = await ensureReview(transport, listing.id, group.id);
      return okResult([
        `Enabled all ${ADMIN_FEATURES.length} features.`,
        group.line,
        listing.line,
        review.line,
      ]);
    } catch (error) {
      return errorResult(errorMessage(error));
    }
  });
