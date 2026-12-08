// effects: pure
/** The stock location machine on `/admin/schema`, drawn from the stock
 *  system. The nodes, the events and the moves live in
 *  `#shared/stock/machines.ts`. This module adds the layout and the facts
 *  that an operator reads at a glance. */

import {
  atlasMachineFrom,
  factsFromNode,
  type MachineLayouts,
} from "#shared/schema-atlas/machine-spec.ts";
import type { AtlasMachine } from "#shared/schema-atlas/types.ts";
import type {
  StockLocationNode,
  StockLocationState,
  StockLocationStatus,
} from "#shared/stock/machines.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";

/** Where each node sits on the map. A location starts on the left and
 *  leaves on the right. The three states that hold it back sit between. */
/* jscpd:ignore-start -- static data, not code */
const LAYOUTS: MachineLayouts<StockLocationStatus> = {
  active: { x: 140, y: 240 },
  full: { x: 420, y: 80 },
  maintenance: { x: 420, y: 400 },
  quarantine: { x: 420, y: 240 },
  retired: { x: 700, y: 240 },
};
/* jscpd:ignore-end */

const yesNo = (flag: boolean): string => (flag ? "yes" : "no");

const machine = STOCK_SYSTEM.machines.location;

export const stockLocationAtlas: AtlasMachine = atlasMachineFrom(
  {
    events: machine.events,
    nodeOf: (state: StockLocationState) => state.status,
    nodes: machine.nodes,
  },
  {
    extraOf: factsFromNode(
      (node: StockLocationNode) => [
        {
          labelKey: "schema.stock_locations.fact.accepts_putaway",
          value: yesNo(node.acceptsPutaway),
        },
        {
          labelKey: "schema.stock_locations.fact.deletable",
          value: yesNo(node.deletable),
        },
      ],
      "active",
    ),
    id: "stock_locations",
    layouts: LAYOUTS,
  },
);
