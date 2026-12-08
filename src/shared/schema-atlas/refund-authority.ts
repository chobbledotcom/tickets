// effects: pure
/** The refund authority machine on `/admin/schema`, drawn from the shared
 * machine spec.
 *
 * The states and transitions live in `refund-machine-spec.ts`, where the
 * mirror test executes every (node × event × representative) cell against
 * the declared expectations. This module only adds what a map needs: layout,
 * wording keys, and the lifecycle facts shown beside each node. One source
 * feeds the map and the checks, so they cannot drift apart. */

import { refundLifecycleFor } from "#payment/refund-authority-lifecycle.ts";
import type { RefundAuthorityState } from "#payment/refund-authority-state.ts";
import {
  REFUND_EVENTS,
  REFUND_NODES,
  type RefundNodeId,
  refundNodeOf,
} from "#payment/refund-machine-spec.ts";
import {
  atlasMachineFrom,
  factsAndStart,
  type MachineLayouts,
} from "#shared/schema-atlas/machine-spec.ts";
import type { AtlasMachine, AtlasState } from "#shared/schema-atlas/types.ts";

/** Where each node sits on the map. */
/* jscpd:ignore-start -- static atlas node coordinates, not code */
const LAYOUTS: MachineLayouts<RefundNodeId> = {
  check: { x: 900, y: 250 },
  choice_not_sent: { x: 370, y: 540 },
  choice_open: { x: 370, y: 400 },
  choice_returned: { x: 640, y: 400 },
  observing: { x: 640, y: 110 },
  ready: { x: 110, y: 250 },
  recorded: { x: 900, y: 540 },
  returned: { x: 640, y: 540 },
  send_armed: { x: 370, y: 110 },
};
/* jscpd:ignore-end */

/** What the lifecycle declaration says ends this state, and where. */
/* jscpd:ignore-start -- atlas fact and machine declaration */
const lifecycleFacts = (state: RefundAuthorityState): AtlasState["facts"] => {
  const lifecycle = refundLifecycleFor(state);
  return [
    { labelKey: "schema.fact.cleared_by", value: lifecycle.clearedBy },
    { labelKey: "schema.fact.route", value: lifecycle.operatorRoute },
  ];
};

/** The whole refund machine: states from the spec's constructors, edges from
 * the real transitions succeeding. Drawn once when this module loads. */
export const refundAuthorityAtlas: AtlasMachine = atlasMachineFrom(
  { events: REFUND_EVENTS, nodeOf: refundNodeOf, nodes: REFUND_NODES },
  {
    extraOf: factsAndStart(lifecycleFacts, "ready"),
    id: "refund",
    layouts: LAYOUTS,
  },
);
/* jscpd:ignore-end */
