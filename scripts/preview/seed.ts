/**
 * Add the preview's example records. The owner login is the same login that
 * completed `/setup`. This command turns on every admin feature, then creates
 * the example group, listing, about page, public copy, images, customers, and
 * reviews. It creates each record only when no record with that name exists,
 * so a later deploy keeps the preview data.
 */

import * as v from "valibot";
import { compact, identity, map, mapBy, sameOrder } from "#fp";
import {
  loginWhenReady,
  type OwnerSiteStep,
} from "#scripts/preview/configure.ts";
import {
  PREVIEW_ATTENDEES,
  PREVIEW_GROUP,
  PREVIEW_IMAGES,
  PREVIEW_LISTING,
  PREVIEW_PAGE,
  PREVIEW_REVIEWS,
} from "#scripts/preview/fixtures.ts";
import {
  csrfTokenOrNull,
  formEntriesOrNull,
  type SiteClient,
} from "#scripts/preview/site-client.ts";
import {
  andThen,
  catchResult,
  eachInOrder,
  mapInOrder,
  type Pace,
  poll,
} from "#scripts/preview/steps.ts";
import {
  ensureListingText,
  ensurePageText,
  setHomePage,
} from "#scripts/preview/text.ts";
import {
  type AdminApiRequest,
  type AdminApiTransport,
  adminApiCustomRoute,
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import type { ItemRefSchema } from "#shared/admin-api-item-links.ts";
import {
  ADMIN_API_RESOURCES,
  type AdminApiResource,
  AttendeeRowSchema,
} from "#shared/admin-api-resources.ts";
import { ADMIN_FEATURES } from "#shared/admin-features.ts";
import { errorMessage } from "#shared/error-message.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";

type ItemRef = v.InferOutput<typeof ItemRefSchema>;
type Named = { id: number; name: string };
type SeedLines = { created: string; kept: string };
type Ensured<Row extends Named> = {
  created: boolean;
  id: number;
  line: string;
  row: Row;
};
type RecordSpec<Row extends Named> = {
  create: () => Promise<Row>;
  lines: SeedLines;
  name: string;
};
type ListableResource = AdminApiResource & {
  readonly listSchema: v.GenericSchema;
};
type ListAnswer<Entry extends ListableResource> = Awaited<
  ReturnType<typeof adminApiList<Entry>>
>;
type CreateAnswer<Entry extends AdminApiResource> = Awaited<
  ReturnType<typeof adminApiWrite<Entry, "create">>
>;
type RootItem<Entry extends AdminApiResource> = {
  body: Parameters<typeof adminApiWrite<Entry, "create">>[4];
  lines: SeedLines;
  name: string;
};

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

/** Run `step` and prefix any thrown error with the record's `name`. */
const namedStep = async <Value>(
  name: string,
  step: () => Promise<Value>,
): Promise<Value> => {
  try {
    return await step();
  } catch (error) {
    throw new Error(`${name}: ${errorMessage(error)}`);
  }
};

/** Ensure every named record in one collection: list once, keep each row that
 * already exists by name, and create the rest in order. */
const ensureRecords = async <Row extends Named>(
  list: () => Promise<readonly Row[]>,
  specs: readonly RecordSpec<Row>[],
): Promise<Ensured<Row>[]> => {
  const byName = mapBy("name", identity<Row>)(await list());
  return mapInOrder(specs, ({ create, lines, name }) =>
    namedStep(name, async () => {
      const existing = byName.get(name);
      if (existing !== undefined) {
        return {
          created: false,
          id: existing.id,
          line: lines.kept,
          row: existing,
        };
      }
      const row = await create();
      return { created: true, id: row.id, line: lines.created, row };
    }),
  );
};

/** Ensure one or many named records on a root admin API resource. */
const rootSeeder =
  (transport: AdminApiTransport) =>
  <Entry extends ListableResource, Row extends Named>(
    entry: Entry,
    listRows: (answer: ListAnswer<Entry>) => readonly Row[],
    createdRow: (answer: CreateAnswer<Entry>) => Row,
  ) => {
    const many = (
      items: readonly RootItem<Entry>[],
      verify?: (row: Row) => void,
    ): Promise<Ensured<Row>[]> =>
      ensureRecords(
        async () => listRows(await adminApiList(transport, entry)),
        items.map(({ body, lines, name }) => ({
          create: async () => {
            const row = createdRow(
              await adminApiWrite(transport, entry, "create", undefined, body),
            );
            verify?.(row);
            return row;
          },
          lines,
          name,
        })),
      );
    const one = async (item: RootItem<Entry>): Promise<Ensured<Row>> =>
      (await many([item]))[0]!;
    return { many, one };
  };

/** The report line of each ensured record. */
const linesOf = map((found: { line: string }) => found.line);

const itemLinkKey = (item: ItemRef): string =>
  `${item.item_type}:${item.item_id}`;

/** Ensure every preview image exists and links to its target records. */
const ensureImages = async (
  transport: AdminApiTransport,
  seed: ReturnType<typeof rootSeeder>,
  itemIds: { listing: number; page: number },
): Promise<string[]> => {
  const ensured = await seed(
    ADMIN_API_RESOURCES.images,
    ({ images }) => images,
    ({ image }) => image,
  ).many(
    PREVIEW_IMAGES.map(({ body }) => ({
      body,
      lines: {
        created: `Image ${body.name} created.`,
        kept: `Image ${body.name} kept.`,
      },
      name: body.name,
    })),
  );
  return mapInOrder(
    PREVIEW_IMAGES.map((image, index) => ({ found: ensured[index]!, image })),
    ({ found, image: { body, itemTypes } }) => {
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
  );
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
        lines: {
          created: `Customer ${person.name} created.`,
          kept: `Customer ${person.name} kept.`,
        },
        name: person.name,
      })),
    ),
  );

/** Ensure every preview review exists and links to both listing and group. */
const ensureReviews = async (
  seed: ReturnType<typeof rootSeeder>,
  listingId: number,
  groupId: number,
): Promise<string[]> => {
  const items: ItemRef[] = [
    { item_id: listingId, item_type: "listing" },
    { item_id: groupId, item_type: "group" },
  ];
  const wanted = items.map(itemLinkKey);
  return linesOf(
    await seed(
      ADMIN_API_RESOURCES.reviews,
      ({ reviews }) => reviews,
      ({ review }) => review,
    ).many(
      PREVIEW_REVIEWS.map((review) => ({
        body: { ...review, items },
        lines: {
          created: `Review ${review.name} created with both links.`,
          kept: `Review ${review.name} kept.`,
        },
        name: review.name,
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
    ({ groups }) => groups,
    ({ group: created }) => created,
  ).one({
    body: PREVIEW_GROUP,
    lines: { created: "Group created.", kept: "Group kept." },
    name: PREVIEW_GROUP.name,
  });
  const listing = await seed(
    ADMIN_API_RESOURCES.listings,
    ({ listings }) => listings,
    ({ listing: created }) => created,
  ).one({
    body: { ...PREVIEW_LISTING, group_ids: [group.id] },
    lines: {
      created: "Listing created in the group.",
      kept: "Listing kept.",
    },
    name: PREVIEW_LISTING.name,
  });
  const listingText = await ensureListingText(transport, listing);
  const page = await seed(
    ADMIN_API_RESOURCES["site-pages"],
    (answer) =>
      answer["site-pages"].map((row) => v.parse(ContentPageRowSchema, row)),
    ({ page: created }) => v.parse(ContentPageRowSchema, created),
  ).one({
    body: PREVIEW_PAGE,
    lines: { created: "About page created.", kept: "About page kept." },
    name: PREVIEW_PAGE.name,
  });
  const pageText = await ensurePageText(transport, page);
  const homeLine = await setHomePage(transport);
  const linked = await linkListingToPage(client, page.id, listing.id);
  const images = await ensureImages(transport, seed, {
    listing: listing.id,
    page: page.id,
  });
  const customers = await ensureAttendees(transport, listing.id);
  const reviews = await ensureReviews(seed, listing.id, group.id);
  return okResult([
    `Enabled all ${ADMIN_FEATURES.length} features.`,
    group.line,
    listing.line,
    listingText,
    page.line,
    pageText,
    homeLine,
    linked,
    ...images,
    ...customers,
    ...reviews,
  ]);
};

/** Add the example records to a preview that is already set up. */
export const seedSite: OwnerSiteStep<string[]> = (client, owner, pace) =>
  andThen(loginWhenReady(client, owner, pace), () =>
    catchResult(seedSignedIn(client, pace)),
  );
