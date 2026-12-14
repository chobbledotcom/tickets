/**
 * Setting up a shop the way another system does: through the admin JSON API
 * with a key that the owner made on the keys page. A test that uses these
 * helpers imports nothing from `src/` and writes nothing to the database.
 */

import { assertEquals } from "@std/assert";
import * as v from "valibot";
import {
  PREVIEW_ATTENDEES,
  PREVIEW_GROUP,
  PREVIEW_LISTING,
} from "#scripts/preview/fixtures.ts";
import { ADMIN_FEATURES } from "#shared/admin-features.ts";
import { type Answer, type Api, createApi } from "#test/blackbox/api.ts";
import { type App, createApp, inProcess } from "#test/blackbox/driver.ts";

/** A listing as the API names it: the number in its address, and the name
 * its public address ends in. */
export interface SeededListing {
  id: number;
  slug: string;
}

const KEY_SHOWN_ONCE = /<pre><code>([A-Za-z0-9_-]+)<\/code><\/pre>/;

/** The owner makes an API key on the keys page and keeps the one copy that the
 * page shows. The owner must be logged in on `app`. */
export const openApiKey = async (app: App, name = "seed"): Promise<string> => {
  const made = await app.submit("/admin/api-keys", { name });
  if (made.status !== 302 || made.location === null) {
    throw new Error(
      `Making the API key answered ${made.status}, not a redirect.`,
    );
  }
  const key = (await app.get(made.location)).html.match(KEY_SHOWN_ONCE)?.[1];
  if (key === undefined) throw new Error(`The keys page shows no ${name} key.`);
  return key;
};

/** A client that sends one of the owner's API keys. */
export const openApi = async (app: App, name = "seed"): Promise<Api> =>
  createApi(app.target, await openApiKey(app, name));

/** The body of an answer with the `expected` status. Any other answer fails
 * and shows what the API said. */
const answered = <Schema extends v.GenericSchema>(
  what: string,
  answer: Answer,
  expected: number,
  schema: Schema,
): v.InferOutput<Schema> => {
  if (answer.status !== expected) {
    throw new Error(
      `${what} answered ${answer.status}: ${JSON.stringify(answer.body)}`,
    );
  }
  return v.parse(schema, answer.body);
};

/** The record of a create that answered 201. */
const created = <Schema extends v.GenericSchema>(
  what: string,
  answer: Answer,
  schema: Schema,
): v.InferOutput<Schema> => answered(`Adding the ${what}`, answer, 201, schema);

const ListingAnswer = v.object({
  listing: v.looseObject({ id: v.number(), slug: v.string() }),
});

const AttendeeAnswer = v.object({
  attendee: v.looseObject({ id: v.number() }),
});

/** The fields of a new listing, as the API reads them. */
export type ListingFields = { max_attendees: number; name: string } & Record<
  string,
  unknown
>;

/** Add a standard listing. A field in `fields` replaces the default. */
export const addListing = async (
  api: Api,
  fields: ListingFields,
): Promise<SeededListing> => {
  const { listing } = created(
    "listing",
    await api.post("/api/admin/listings", {
      listing_type: "standard",
      ...fields,
    }),
    ListingAnswer,
  );
  return { id: listing.id, slug: listing.slug };
};

const GroupAnswer = v.object({ group: v.looseObject({ id: v.number() }) });

/** Add a group and give back its number. */
export const addGroup = async (api: Api, name: string): Promise<number> =>
  created(
    "group",
    await api.post("/api/admin/groups", { max_attendees: 10, name }),
    GroupAnswer,
  ).group.id;

const ImageAnswer = v.object({
  image: v.looseObject({
    id: v.number(),
    thumb_url: v.string(),
    url: v.string(),
  }),
});

/** An image as the admin API answers after an upload. */
export interface SeededImage {
  id: number;
  thumb_url: string;
  url: string;
}

/** A real 1×1 PNG as base64 text, the smallest file an image create takes. */
const ONE_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

/** Upload a 1×1 PNG to the image library and return its id and URLs. */
export const uploadImage = async (
  api: Api,
  name: string,
  extra: Record<string, unknown> = {},
): Promise<SeededImage> => {
  const { image } = created(
    "image",
    await api.post("/api/admin/images", {
      content_type: "image/png",
      file: ONE_PIXEL_PNG,
      name,
      ...extra,
    }),
    ImageAnswer,
  );
  return { id: image.id, thumb_url: image.thumb_url, url: image.url };
};

/** Add an image to the library, show it on one record after the record's
 * other images, and give back its number. The site needs image storage. */
export const addImage = async (
  api: Api,
  name: string,
  item: { item_id: number; item_type: string },
): Promise<number> => {
  const { id } = await uploadImage(api, name);
  answered(
    `Showing image ${id}`,
    await api.put(`/api/admin/images/${id}`, { items: [item] }),
    200,
    v.unknown(),
  );
  return id;
};

/** The fields of a new booking: who books, how many places, and the money
 * that the booking already carries. */
export interface BookingFields {
  adjustments?: unknown[];
  email?: string;
  name: string;
  payments?: unknown[];
  quantity?: number;
}

/** Book places on a listing for one person. The booking goes through the
 * same validation as any other booking, so the listing must allow the
 * quantity. Gives back the number of the booking. */
export const addBooking = async (
  api: Api,
  listing: SeededListing,
  { email = "buyer@example.com", name, quantity = 1, ...money }: BookingFields,
): Promise<number> =>
  created(
    "booking",
    await api.post("/api/admin/attendees", {
      email,
      lines: [{ listingId: listing.id, quantity }],
      name,
      ...money,
    }),
    AttendeeAnswer,
  ).attendee.id;

/** Sign in as the owner with every feature open, so that each section shows. */
export const loggedInWithFeatures = async (): Promise<App> => {
  const app = createApp(inProcess);
  await app.logIn();
  for (const { slug } of ADMIN_FEATURES) {
    await app.submit(`/admin/features/${slug}`, { enabled: "true" });
  }
  return app;
};

/** A logged-in owner and a key for the admin JSON API. */
export interface Shop {
  api: Api;
  app: App;
}

/** A shop with every feature on, and a key for its admin JSON API. */
export const openShop = async (): Promise<Shop> => {
  const app = await loggedInWithFeatures();
  return { api: await openApi(app), app };
};

/** One listing, one group and one booking, made through the API. */
export const addShopRecords = async (api: Api) => {
  const listing = await addListing(api, {
    max_attendees: PREVIEW_LISTING.max_attendees,
    name: PREVIEW_LISTING.name,
  });
  const groupId = await addGroup(api, PREVIEW_GROUP.name);
  const attendeeId = await addBooking(api, listing, {
    name: PREVIEW_ATTENDEES[0].name,
  });
  return { attendeeId, groupId, listing };
};

const IdRow = v.looseObject({ id: v.number() });

/** The id of the `key` record in a create that answered 201. */
export const createdId = async (
  api: Api,
  path: string,
  key: string,
  body: unknown,
): Promise<number> =>
  created(key, await api.post(path, body), v.object({ [key]: IdRow }))[key]!.id;

/** The id of the newest child that a create of a child answered with. */
export const childId = async (
  api: Api,
  path: string,
  parentKey: string,
  childrenKey: string,
  body: unknown,
): Promise<number> => {
  const parent = created(
    childrenKey,
    await api.post(path, body),
    v.object({
      [parentKey]: v.looseObject({
        [childrenKey]: v.pipe(v.array(IdRow), v.minLength(1)),
      }),
    }),
  )[parentKey]!;
  return parent[childrenKey]!.at(-1)!.id;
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
export const addedThrough = async (
  app: App,
  page: string,
  add: () => Promise<unknown>,
): Promise<number> => {
  const before = await linkedIds(app, page, page);
  await add();
  const added = [...(await linkedIds(app, page, page))].filter(
    (id) => !before.has(id),
  );
  assertEquals(added.length, 1, `${page} shows no one new record.`);
  return added[0]!;
};
