import { VALID_DAY_NAMES } from "#shared/day-names.ts";
import type { StockItemEvent } from "#shared/stock/machines.ts";

const dailyHire = {
  bookable_days: [...VALID_DAY_NAMES],
  listing_type: "daily" as const,
  location: "Bristol and the surrounding area",
  max_attendees: 12,
  max_quantity: 5,
  maximum_days_after: 365,
  minimum_days_before: 0,
  uses_logistics: true,
};

const sound = "Live Sound Hire";
const lights = "Stage Lighting Hire";

export const HIRE_LISTINGS = [
  {
    ...dailyHire,
    description: "Hire a portable speaker, two microphones and power leads.",
    name: sound,
  },
  {
    ...dailyHire,
    description: "Hire two LED stage lights with power leads and DMX cables.",
    name: lights,
  },
] as const;

/* jscpd:ignore-start -- static data, not code */
const microphone = {
  description: "Handheld vocal microphone with a stand clip.",
  name: "Vocal Microphone",
  poolName: "Stage Microphones",
  weight_g: 320,
} as const;
const speaker = {
  description: "Powered speaker with a 10-inch driver and a built-in mixer.",
  name: "Portable Speaker",
  poolName: "Portable Speakers",
  weight_g: 12_400,
} as const;
const light = {
  description: "LED wash light with a floor bracket and DMX control.",
  name: "LED Wash Light",
  poolName: "Stage Lights",
  weight_g: 3_200,
} as const;
const mixer = {
  description: "Spare six-channel mixer for small venues.",
  name: "Compact Mixer",
  weight_g: 1_600,
} as const;
/* jscpd:ignore-end */

const unit = <
  const Sku extends string,
  const Model extends { description: string; name: string; weight_g: number },
  const Path extends string,
>(
  sku: Sku,
  { description, name, weight_g, ...pool }: Model,
  locationPath: Path,
  events: readonly StockItemEvent[] = [],
) =>
  ({
    ...pool,
    body: {
      description,
      item_kind: "primary",
      name: `${name} ${sku}`,
      quantity: 1,
      sku,
      tracking_mode: "unit",
      weight_g,
    },
    events,
    locationPath,
  }) as const;

const cable = <const Sku extends string>(
  sku: Sku,
  name: string,
  description: string,
  quantity: number,
  weight_g: number,
) =>
  ({
    body: {
      description,
      item_kind: "accessory",
      name,
      quantity,
      sku,
      tracking_mode: "bulk",
      weight_g,
    },
    events: [],
    locationPath: "WH1/A",
  }) as const;

const maintenance = ["report_damaged", "start_maintenance"] as const;

export const HIRE_ITEMS = [
  unit("MIC-02", microphone, "VAN1"),
  unit("MIC-03", microphone, "VAN1"),
  unit("MIC-04", microphone, "WH1/A"),
  unit("PA-02", speaker, "VAN1"),
  unit("PA-03", speaker, "WH1/A"),
  unit("PA-04", speaker, "WH1/A", maintenance),
  unit("LED-01", light, "VAN1"),
  unit("LED-02", light, "VAN1"),
  unit("LED-03", light, "WH1/A"),
  unit("LED-04", light, "WH1/A", maintenance),
  cable("PWR-10", "Power Leads", "10-metre mains extension leads.", 20, 1_200),
  cable("DMX-5", "DMX Cables", "5-metre lighting control cables.", 12, 300),
  unit("MIX-01", mixer, "WH1/A"),
  cable("CBL-01", "Power Cables", "Spare stage power cables.", 5, 300),
] as const;

/* jscpd:ignore-start -- static data, not code */
export const HIRE_ITEM_LINKS = [
  { itemSku: "PWR-10", listingName: sound, quantityRequired: 2 },
  { itemSku: "PWR-10", listingName: lights, quantityRequired: 2 },
  { itemSku: "DMX-5", listingName: lights, quantityRequired: 2 },
] as const;

export const HIRE_POOL_LINKS = [
  { listingName: sound, poolName: microphone.poolName, quantityRequired: 2 },
  { listingName: sound, poolName: speaker.poolName, quantityRequired: 1 },
  { listingName: lights, poolName: light.poolName, quantityRequired: 2 },
] as const;
/* jscpd:ignore-end */

const kitCable = <const Parent extends string, const Cable extends string>(
  parentSku: Parent,
  accessorySku: Cable,
  quantityRequired: number,
) =>
  ({
    accessorySku,
    packedInsideParent: false,
    parentSku,
    quantityRequired,
    requiredInKit: true,
  }) as const;

export const HIRE_ACCESSORIES = [
  ...(["PA-02", "PA-03"] as const).map((sku) => kitCable(sku, "PWR-10", 2)),
  ...(["LED-01", "LED-02"] as const).flatMap((sku) => [
    kitCable(sku, "PWR-10", 1),
    kitCable(sku, "DMX-5", 1),
  ]),
] as const;
