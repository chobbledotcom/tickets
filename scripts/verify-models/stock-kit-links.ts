import {
  type KitCommand,
  type KitFault,
  observeKitLinks,
} from "#scripts/verify-models/stock-kit-observed.ts";
import { linkTrailModel } from "#scripts/verify-models/stock-link-model.ts";

/* jscpd:ignore-start -- static data, not code */
const fields = {
  accessory: "Int",
  action: "Str",
  afterA: "Str",
  afterAB: "Int",
  afterAC: "Int",
  afterB: "Str",
  afterBA: "Int",
  afterBC: "Int",
  afterC: "Str",
  afterCA: "Int",
  afterCB: "Int",
  beforeA: "Str",
  beforeAB: "Int",
  beforeAC: "Int",
  beforeB: "Str",
  beforeBA: "Int",
  beforeBC: "Int",
  beforeC: "Str",
  beforeCA: "Int",
  beforeCB: "Int",
  outcome: "Str",
  packed: "Bool",
  parent: "Int",
  quantity: "Int",
} as const;

const doublePackedCommand: KitCommand = ["attach", 1, 3, 1, true];

const victims = {
  cycleLink: ["attach", 3, 1, 1, false],
  retiredLinked: ["retire", 1, 0, 0, false],
  wrongEdge: ["update", 1, 3, 2, false],
} as const satisfies Record<KitFault, KitCommand>;

/** One reachable path through the three-item kit DAG covering cycles,
 *  multi-parent packing, unit quantities, retirement, and deletion. */
const trail: readonly KitCommand[] = [
  ["attach", 1, 1, 1, false],
  ["attach", 1, 2, 2, true],
  ["attach", 2, 1, 1, false],
  ["attach", 1, 2, 1, false],
  ["attach", 2, 3, 2, false],
  ["attach", 2, 3, 1, true],
  victims.cycleLink,
  doublePackedCommand,
  ["attach", 1, 3, 1, false],
  ["update", 1, 3, 1, true],
  ["update", 2, 3, 1, true],
  ["update", 2, 3, 2, false],
  ["update", 2, 3, 1, false],
  ["update", 1, 3, 1, true],
  ["setUnit", 2, 0, 0, false],
  ["setBulk", 3, 0, 0, false],
  victims.wrongEdge,
  ["update", 1, 2, 1, true],
  ["setUnit", 2, 0, 0, false],
  victims.retiredLinked,
  ["retire", 3, 0, 0, false],
  ["deleteItem", 1, 0, 0, false],
  ["detach", 1, 2, 0, false],
  ["detach", 1, 2, 0, false],
  ["update", 1, 2, 1, false],
  ["detach", 1, 3, 0, false],
  ["retire", 1, 0, 0, false],
  ["retire", 1, 0, 0, false],
  ["attach", 1, 2, 1, false],
  ["attach", 2, 1, 1, false],
  ["deleteItem", 1, 0, 0, false],
  ["attach", 1, 2, 1, false],
  ["attach", 2, 1, 1, false],
  ["retire", 1, 0, 0, false],
  ["setUnit", 1, 0, 0, false],
  ["setBulk", 1, 0, 0, false],
  ["deleteItem", 1, 0, 0, false],
  ["detach", 2, 3, 0, false],
  ["setUnit", 3, 0, 0, false],
];
/* jscpd:ignore-end */

export const stockKitModel = linkTrailModel({
  factSet: "KitFacts",
  fields,
  initialFault: { beforeAB: 1, beforeBA: 1 },
  moduleName: "StockKitLinksData",
  observe: observeKitLinks,
  patches: {
    doublePacked: [doublePackedCommand, { afterAC: 3, outcome: "written" }],
  },
  trail,
  victims,
});
