/**
 * The steps that every attribute test shares: the owner turns every feature
 * on, and another system makes attributes, options, and listings through the
 * admin JSON API.
 */

import * as v from "valibot";
import { requireValue } from "#shared/required-value.ts";
import type { Answer, Api } from "#test/blackbox/api.ts";
import type { App } from "#test/blackbox/driver.ts";
import {
  addListing,
  childId,
  createdId,
  loggedInWithFeatures,
  openApi,
  type SeededListing,
} from "#test/blackbox/seed.ts";

export const ADMIN_ATTRIBUTES = "/admin/attributes";
export const ATTRIBUTES = "/api/admin/attributes";

export const AttributeOptionRow = v.object({
  attribute_id: v.number(),
  id: v.number(),
  sort_order: v.number(),
  text: v.string(),
});

export const AttributeRow = v.object({
  id: v.number(),
  name: v.string(),
  options: v.array(AttributeOptionRow),
  scope: v.string(),
  sort_order: v.number(),
});

export const AttributeEnvelope = v.object({ attribute: AttributeRow });
export const AttributeListEnvelope = v.object({
  attributes: v.array(AttributeRow),
});

/** Extract the numeric attribute id from an admin attribute redirect URL. */
export const attributeIdFrom = (location: string): number =>
  Number(
    requireValue(
      /\/admin\/attributes\/(\d+)/.exec(location),
      "attribute redirect id",
    )[1],
  );

const ErrorAnswer = v.object({ error: v.string() });

/** An attribute with its one option. */
export interface SeededAttribute {
  id: number;
  optionId: number;
}

/** A shop with every feature on, and a key for its API. */
export const openShop = async (): Promise<{ api: Api; app: App }> => {
  const app = await loggedInWithFeatures();
  return { api: await openApi(app), app };
};

/** One attribute with one option. Without `scope`, the attribute gets the
 *  scope of a new attribute. */
export const addAttribute = async (
  api: Api,
  name: string,
  option: string,
  scope?: string,
): Promise<SeededAttribute> => {
  const id = await createdId(api, ATTRIBUTES, "attribute", { name, scope });
  const optionId = await childId(
    api,
    `${ATTRIBUTES}/${id}/options`,
    "attribute",
    "options",
    { text: option },
  );
  return { id, optionId };
};

/** One listing that selected the option of each of these attributes. */
export const addListingWith = (
  api: Api,
  name: string,
  attributes: SeededAttribute[],
): Promise<SeededListing> =>
  addListing(api, {
    attribute_option_ids: attributes.map(({ optionId }) => optionId),
    max_attendees: 5,
    name,
  });

/** The value of one field of one record that the API answers. */
const fieldOf = async (
  api: Api,
  path: string,
  record: string,
  field: string,
): Promise<unknown> =>
  v.parse(
    v.object({ [record]: v.record(v.string(), v.unknown()) }),
    (await api.get(path)).body,
  )[record]![field];

/** The scope that the API answers for one attribute. */
export const scopeOf = (api: Api, id: number): Promise<unknown> =>
  fieldOf(api, `${ATTRIBUTES}/${id}`, "attribute", "scope");

/** The option ids that the API answers for one listing. */
export const selectionOf = (
  api: Api,
  listing: SeededListing,
): Promise<unknown> =>
  fieldOf(
    api,
    `/api/admin/listings/${listing.id}`,
    "listing",
    "attribute_option_ids",
  );

/** The status and the error message of one answer. */
export const refusalOf = (answer: Answer): [number, string | null] => [
  answer.status,
  v.is(ErrorAnswer, answer.body) ? answer.body.error : null,
];

/** A change of the fields of one attribute over the API. */
export const changeAttribute = (
  api: Api,
  attribute: SeededAttribute,
  fields: Record<string, string>,
): Promise<Answer> => api.put(`${ATTRIBUTES}/${attribute.id}`, fields);

/** A change of the options that one listing selected, over the API. */
export const reselect = (
  api: Api,
  listing: SeededListing,
  attributes: SeededAttribute[],
): Promise<Answer> =>
  api.put(`/api/admin/listings/${listing.id}`, {
    attribute_option_ids: attributes.map(({ optionId }) => optionId),
  });

/** Whether the Attributes tab of the listing shows the box of the option,
 *  and whether the box is ticked. */
export const boxOf = async (
  app: App,
  listing: SeededListing,
  { optionId }: SeededAttribute,
): Promise<"absent" | "empty" | "ticked"> => {
  const { html } = await app.get(`/admin/listing/${listing.id}/attributes`);
  const box = `name="optionIds" type="checkbox" value="${optionId}">`;
  if (html.includes(`<input checked ${box}`)) return "ticked";
  return html.includes(`<input ${box}`) ? "empty" : "absent";
};

/** A shop with two attributes for listings and three listings: Walk selected
 *  Pace, Run selected Level, and Hike selected both. */
export const openWalks = async () => {
  const { api, app } = await openShop();
  const pace = await addAttribute(api, "Pace", "Slow");
  const level = await addAttribute(api, "Level", "Easy");
  return {
    api,
    app,
    hike: await addListingWith(api, "Hike", [pace, level]),
    level,
    pace,
    run: await addListingWith(api, "Run", [level]),
    walk: await addListingWith(api, "Walk", [pace]),
  };
};

/** A shop with one attribute of each scope, and one listing that selected
 *  the option of the attribute for listings. */
export const openScopes = async () => {
  const { api, app } = await openShop();
  const forListings = await addAttribute(api, "Difficulty", "Easy");
  return {
    api,
    app,
    forAll: await addAttribute(api, "Colour", "Red", "all"),
    forListings,
    forLocations: await addAttribute(api, "Hazard", "Cold", "location"),
    forStock: await addAttribute(api, "Voltage", "12 V", "stock"),
    show: await addListingWith(api, "Show", [forListings]),
  };
};
