/**
 * Pure schemas, constants, fixtures, HTML parsers, and form builders for the
 * preview's example service events and service costs.
 */

import * as v from "valibot";
import { BUSINESS_COST } from "#accounting/accounts.ts";
import { requiredMapValue } from "#fp";
import {
  PREVIEW_LISTINGS,
  type PreviewListingName,
} from "#scripts/preview/fixtures.ts";
import type { Fields, Page } from "#scripts/preview/site-client.ts";
import { decodeHtmlEntities } from "#shared/html-entities.ts";
import { requireValue } from "#shared/required-value.ts";
import { isIsoDate } from "#shared/validation/date-string.ts";
import { integerAtLeast } from "#shared/validation/number.ts";

export const SERVICING_LIST_PATH = "/admin/servicing";
export const SERVICING_NEW_PATH = "/admin/servicing/new";

const FORM_ACCEPTED = 302;
const SERVICING_LINK_PATTERN =
  /<a\b[^>]*\shref="\/admin\/servicing\/(\d+)"[^>]*>([^<]*)<\/a>/gi;
const SERVICING_REDIRECT_PATTERN = /^\/admin\/servicing\/(\d+)(?:[?#]|$)/;
const COSTS_SECTION_PATTERN =
  /<section\b[^>]*\bid="servicing-costs"[^>]*>([\s\S]*?)<\/section>/i;

const PREVIEW_LISTING_NAMES: readonly PreviewListingName[] =
  PREVIEW_LISTINGS.map((listing) => listing.name);

const PreviewListingNameSchema = v.picklist(PREVIEW_LISTING_NAMES);

const PreviewServicingHoldSchema = v.object({
  listingName: PreviewListingNameSchema,
  quantity: integerAtLeast(1),
});

const PreviewServicingCostTargetSchema = v.variant("kind", [
  v.object({ kind: v.literal("business") }),
  v.object({
    kind: v.literal("listing"),
    listingName: PreviewListingNameSchema,
  }),
]);

export const PreviewServicingCostSchema = v.object({
  amount: v.pipe(v.string(), v.regex(/^\d+\.\d{2}$/)),
  key: v.pipe(v.string(), v.minLength(1)),
  memo: v.pipe(v.string(), v.minLength(1)),
  target: PreviewServicingCostTargetSchema,
});

export const PreviewServicingEventSchema = v.object({
  costs: v.pipe(v.array(PreviewServicingCostSchema), v.readonly()),
  holds: v.pipe(v.array(PreviewServicingHoldSchema), v.readonly()),
  name: v.pipe(v.string(), v.minLength(1)),
  startDate: v.nullable(v.pipe(v.string(), v.check(isIsoDate))),
});

export type PreviewServicingCost = v.InferOutput<
  typeof PreviewServicingCostSchema
>;

export type PreviewServicingEvent = v.InferOutput<
  typeof PreviewServicingEventSchema
>;

/** Example service events seeded on the preview: one holding a listing with a
 * listing cost, and one holding no places with an other business cost. */
export const PREVIEW_SERVICING_EVENTS = [
  {
    costs: [
      {
        amount: "45.00",
        key: "preview:servicing:stage-rig-check:cables",
        memo: "Speaker cable replacement",
        target: { kind: "listing", listingName: "Acoustic Night" },
      },
    ],
    holds: [{ listingName: "Acoustic Night", quantity: 1 }],
    name: "Stage rig check",
    startDate: null,
  },
  {
    costs: [
      {
        amount: "120.00",
        key: "preview:servicing:venue-insurance:renewal",
        memo: "Public liability renewal",
        target: { kind: "business" },
      },
    ],
    holds: [],
    name: "Venue insurance",
    startDate: "2026-11-24",
  },
] as const satisfies readonly PreviewServicingEvent[];

/** Admin path of one service event's edit and cost page. */
export const servicingEditPath = (id: number): string =>
  `${SERVICING_LIST_PATH}/${id}`;

const SERVICING_LINES = {
  cost: { noun: "Service cost", written: "recorded" },
  event: { noun: "Service event", written: "created" },
} as const;

/** Report line for one ensured service event or service cost. */
export const servicingLine = (
  kind: keyof typeof SERVICING_LINES,
  label: string,
  written: boolean,
): string => {
  const { noun, written: verb } = SERVICING_LINES[kind];
  return `${noun} ${label} ${written ? verb : "kept"}.`;
};

/** Parse existing service event names and ids from `/admin/servicing` HTML. */
export const servicingIdsByName = (html: string): Map<string, number> =>
  new Map(
    [...html.matchAll(SERVICING_LINK_PATTERN)].map((match) => [
      decodeHtmlEntities(
        requireValue(match[2], "Servicing link text missing"),
      ).trim(),
      Number(requireValue(match[1], "Servicing link id missing")),
    ]),
  );

/** Extract the created service event id from a `302 /admin/servicing/:id` response. */
export const createdServicingIdOrNull = (page: Page): number | null => {
  if (page.status !== FORM_ACCEPTED || page.location === null) return null;
  const match = page.location.match(SERVICING_REDIRECT_PATTERN);
  return match === null ? null : Number(match[1]);
};

/** Form fields for creating one preview service event on `/admin/servicing/new`. */
export const servicingCreateFields = (
  spec: PreviewServicingEvent,
  listingIdByName: ReadonlyMap<string, number>,
): Fields => ({
  name: spec.name,
  ...(spec.startDate === null ? {} : { startDate: spec.startDate }),
  ...Object.fromEntries(
    spec.holds.map(({ listingName, quantity }) => [
      `quantity${requiredMapValue(listingIdByName, listingName)}`,
      String(quantity),
    ]),
  ),
});

/** Form fields for recording one preview service cost on `/admin/servicing/:id`. */
export const servicingCostFields = (
  eventId: number,
  cost: PreviewServicingCost,
  listingIdByName: ReadonlyMap<string, number>,
): Fields => ({
  amount: cost.amount,
  costIdempotencyKey: `${cost.key}:${eventId}`,
  memo: cost.memo,
  targetListingId:
    cost.target.kind === "business"
      ? BUSINESS_COST
      : String(requiredMapValue(listingIdByName, cost.target.listingName)),
});

/** True when the recorded-costs section on `/admin/servicing/:id` already shows `memo`. */
export const hasRecordedCost = (html: string, memo: string): boolean => {
  const section = html.match(COSTS_SECTION_PATTERN)?.[1];
  return section !== undefined && decodeHtmlEntities(section).includes(memo);
};
