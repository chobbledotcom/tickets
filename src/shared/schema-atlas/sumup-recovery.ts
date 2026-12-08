// effects: pure
/** The SumUp checkout-recovery machine on `/admin/schema`, drawn from the
 * shared machine spec.
 *
 * The nodes, the events and the moves live in
 * `sumup-recovery-machine-spec.ts`, where the mirror test executes every
 * (node × event) cell against the real transition. This module only adds
 * layout and the two facts an operator needs at a glance: whether a state may
 * be holding money nobody has accounted for, and whether it can be deleted. */

import {
  RECOVERY_EVENTS,
  RECOVERY_NODES,
  recoveryNodeOf,
  type SumupRecoveryState,
} from "#payment/sumup-recovery-machine-spec.ts";
import {
  atlasMachineFrom,
  factsFromNode,
  type MachineLayouts,
} from "#shared/schema-atlas/machine-spec.ts";
import type { AtlasMachine } from "#shared/schema-atlas/types.ts";

/** Where each node sits on the map: creation on the left, the two closed
 * answers on the right, and the state that still owes somebody below. */
/* jscpd:ignore-start -- static atlas node coordinates, not code */
const LAYOUTS: MachineLayouts<SumupRecoveryState> = {
  finished: { x: 820, y: 80 },
  owed: { x: 820, y: 400 },
  staged: { x: 140, y: 240 },
  unpaid: { x: 820, y: 240 },
  waiting: { x: 480, y: 240 },
};
/* jscpd:ignore-end */

/** The whole recovery machine, with each node's two operator-facing facts.
 * Drawn once when this module loads. */
export const sumupRecoveryAtlas: AtlasMachine = atlasMachineFrom(
  { events: RECOVERY_EVENTS, nodeOf: recoveryNodeOf, nodes: RECOVERY_NODES },
  {
    extraOf: factsFromNode(
      (node) => [
        {
          labelKey: "schema.sumup_recovery.fact.owes_money",
          value: node.owesMoney,
        },
        {
          labelKey: "schema.sumup_recovery.fact.kept",
          value: node.prunable ? "deleted once old" : "kept until answered",
        },
      ],
      "staged",
    ),
    id: "sumup_recovery",
    layouts: LAYOUTS,
  },
);
