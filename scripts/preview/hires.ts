import { type HIRE_ITEMS, HIRE_LISTINGS } from "#scripts/preview/hire-stock.ts";
import type { AllocationCreateStatus } from "#shared/stock/machines.ts";

const [sound, lights] = HIRE_LISTINGS;

type HireItem = {
  fromHold?: boolean;
  sku: (typeof HIRE_ITEMS)[number]["body"]["sku"];
  quantity?: number;
  kit?: boolean;
};

type Hire = {
  name: string;
  address: string;
  listingName: (typeof HIRE_LISTINGS)[number]["name"];
  day: number;
  durationDays: number;
  quantity: number;
  times: readonly [string, string];
  status: AllocationCreateStatus | "returned";
  stock: readonly HireItem[];
};

/** Day zero is the date of the first Tour Van run. */
/* jscpd:ignore-start -- static data, not code */
export const PREVIEW_HIRES: readonly [Hire, ...Hire[]] = [
  {
    address: "Lantern Hall, Bristol",
    day: 0,
    durationDays: 1,
    listingName: sound.name,
    name: "Sam Rivera",
    quantity: 1,
    status: "reserved",
    stock: [
      { fromHold: true, kit: true, sku: "PA-02" },
      { sku: "MIC-02" },
      { sku: "MIC-03" },
    ],
    times: ["09:15", "17:30"],
  },
  {
    address: "Harbour Rehearsal Rooms, Bristol",
    day: -2,
    durationDays: 1,
    listingName: sound.name,
    name: "Leon Price",
    quantity: 1,
    status: "checked_out",
    stock: [{ sku: "PA-03" }],
    times: ["10:00", "19:30"],
  },
  {
    address: "Westbank Arts Centre, Bristol",
    day: 4,
    durationDays: 3,
    listingName: sound.name,
    name: "Ellis Wong",
    quantity: 2,
    status: "reserved",
    stock: [{ kit: true, sku: "PA-02" }, { sku: "MIC-02" }],
    times: ["11:00", "20:30"],
  },
  {
    address: "College Green Bandstand, Bristol",
    day: 9,
    durationDays: 1,
    listingName: sound.name,
    name: "Morgan Bell",
    quantity: 1,
    status: "reserved",
    stock: [],
    times: ["12:30", "16:30"],
  },
  {
    address: "Orchard Street Theatre, Bristol",
    day: -4,
    durationDays: 2,
    listingName: lights.name,
    name: "Nora Lane",
    quantity: 1,
    status: "returned",
    stock: [{ sku: "LED-03" }],
    times: ["10:45", "21:00"],
  },
  {
    address: "Riverside Studios, Bristol",
    day: 0,
    durationDays: 1,
    listingName: lights.name,
    name: "Alex Shaw",
    quantity: 1,
    status: "checked_out",
    stock: [
      { kit: true, sku: "LED-01" },
      { kit: true, sku: "LED-02" },
    ],
    times: ["08:00", "15:45"],
  },
  {
    address: "Clifton Assembly Rooms, Bristol",
    day: 3,
    durationDays: 3,
    listingName: lights.name,
    name: "Imani Cole",
    quantity: 1,
    status: "reserved",
    stock: [
      { sku: "LED-03" },
      { quantity: 2, sku: "DMX-5" },
      { quantity: 2, sku: "PWR-10" },
    ],
    times: ["14:00", "19:15"],
  },
  {
    address: "Westbank Arts Centre, Bristol",
    day: 4,
    durationDays: 2,
    listingName: lights.name,
    name: "Robin Ford",
    quantity: 2,
    status: "reserved",
    stock: [{ quantity: 4, sku: "DMX-5" }],
    times: ["11:15", "21:45"],
  },
];
/* jscpd:ignore-end */

/** A unit takes its status from an active allocation. Bulk stock does not. */
export const hireUnitStatuses = new Map<string, AllocationCreateStatus>(
  PREVIEW_HIRES.flatMap(({ stock, status }) =>
    status === "returned"
      ? []
      : stock
          .filter(({ quantity }) => !quantity)
          .map(({ sku }) => [sku, status] as const),
  ),
);
