import {
  PREVIEW_ATTENDEES,
  PREVIEW_IMAGES,
  PREVIEW_REVIEWS,
  PREVIEW_STOCK_ITEMS,
  PREVIEW_STOCK_LOCATIONS,
} from "#scripts/preview/fixtures.ts";
import { warehouseRecordLine } from "#scripts/preview/warehouse.ts";
import { ADMIN_FEATURES } from "#shared/admin-features.ts";
import {
  STOCK_ITEM_MACHINE,
  STOCK_LOCATION_MACHINE,
} from "#shared/stock/machines.ts";

type StockMachine = typeof STOCK_LOCATION_MACHINE | typeof STOCK_ITEM_MACHINE;

/** The status a stock record lands on after applying `events` from its start. */
const finalStatusOf = (
  machine: StockMachine,
  events: readonly string[],
): string | null => {
  if (events.length === 0) return null;
  const end = events.reduce(
    (current, event) => {
      const planned = machine.plan(current as never, {
        event: event as never,
        revision: current.revision,
      });
      if (!planned.ok) {
        throw new Error(
          `Invalid preview event ${event} from ${current.status}`,
        );
      }
      return planned.value;
    },
    { revision: 1, status: machine.start },
  );
  return end.status;
};

/** Build the expected seed report lines for a fresh or repeat run. */
export const seedLines = (
  mode: "created" | "kept",
  overrides: Partial<{
    images: readonly string[];
    listingText: string;
    pageText: string;
  }> = {},
): string[] => {
  const created = mode === "created";
  return [
    `Enabled all ${ADMIN_FEATURES.length} features.`,
    created ? "Group created." : "Group kept.",
    created ? "Listing created in the group." : "Listing kept.",
    overrides.listingText ??
      (created ? "Listing text set." : "Listing text kept."),
    created ? "About page created." : "About page kept.",
    overrides.pageText ??
      (created ? "About page text set." : "About page text kept."),
    created ? "Home page text set." : "Home page text kept.",
    created
      ? "Listing linked to the about page."
      : "Listing already linked to the about page.",
    ...(overrides.images ??
      PREVIEW_IMAGES.map(({ body }) =>
        created ? `Image ${body.name} linked.` : `Image ${body.name} kept.`,
      )),
    ...PREVIEW_ATTENDEES.map((person) => `Customer ${person.name} ${mode}.`),
    ...PREVIEW_REVIEWS.map((review) =>
      created
        ? `Review ${review.name} created with both links.`
        : `Review ${review.name} kept.`,
    ),
    ...PREVIEW_STOCK_LOCATIONS.map((loc) =>
      warehouseRecordLine(
        "Location",
        loc.path,
        created,
        finalStatusOf(STOCK_LOCATION_MACHINE, loc.events),
      ),
    ),
    ...PREVIEW_STOCK_ITEMS.map((item) =>
      warehouseRecordLine(
        "Stock item",
        item.body.sku,
        created,
        finalStatusOf(STOCK_ITEM_MACHINE, item.events),
      ),
    ),
  ];
};
