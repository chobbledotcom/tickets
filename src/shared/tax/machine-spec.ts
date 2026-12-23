// effects: pure
import {
  type MachineEvent,
  type MachineNode,
  machineRep,
} from "#shared/schema-atlas/machine-spec.ts";
import { assessTax } from "#shared/tax/assessment.ts";
import {
  reassessTax,
  refundTax,
  setTaxCharges,
  TAX_STATE_KINDS,
  type TaxState,
} from "#shared/tax/transitions.ts";
import {
  NO_TAX,
  type TaxBasisInput,
  type TaxPolicy,
} from "#shared/tax/types.ts";

/** Settings are not booking state: changing them never rewrites an assessment. */
type TaxMachineState = { booking: TaxState; setting: TaxPolicy };
type TaxNodeId = TaxState["kind"];
export const taxNodeOf = (state: TaxMachineState): TaxNodeId =>
  state.booking.kind;

/* jscpd:ignore-start -- static tax policy fixtures */
const TAX_POLICIES = [
  { id: "none", policy: NO_TAX },
  { id: "add", policy: { mode: "add_to_total", rateBasisPoints: 2000 } },
  {
    id: "included",
    policy: { mode: "calculate_from_total", rateBasisPoints: 2000 },
  },
  { id: "add_zero", policy: { mode: "add_to_total", rateBasisPoints: 0 } },
  {
    id: "included_zero",
    policy: { mode: "calculate_from_total", rateBasisPoints: 0 },
  },
  {
    id: "add_fraction",
    policy: { mode: "add_to_total", rateBasisPoints: 1751 },
  },
  {
    id: "included_fraction",
    policy: { mode: "calculate_from_total", rateBasisPoints: 1751 },
  },
] as const satisfies readonly { id: string; policy: TaxPolicy }[];
/* jscpd:ignore-end */

/** Half-cent, allocation ties, signed discounts/surcharges, empty totals and a
 * taxed charge. Every basis holds one charge, so the charge event applies to
 * each of them. */
/* jscpd:ignore-start -- static data, not code */
const TAX_BASES: readonly { id: string; basis: TaxBasisInput }[] = [
  {
    basis: {
      charges: [{ gross: 0 }],
      lines: [{ gross: 3, listingId: 1 }],
      modifiers: [],
    },
    id: "half",
  },
  {
    basis: {
      charges: [{ gross: 0 }],
      lines: [
        { gross: 1, listingId: 1 },
        { gross: 1, listingId: 2 },
      ],
      modifiers: [{ delta: 1, modifierId: 1 }],
    },
    id: "ties",
  },
  {
    basis: {
      charges: [{ gross: 0 }],
      lines: [
        { gross: 1001, listingId: 1 },
        { gross: 499, listingId: 2 },
      ],
      modifiers: [
        { delta: -137, modifierId: 1 },
        { delta: 63, modifierId: 2 },
      ],
    },
    id: "discount",
  },
  {
    basis: {
      charges: [{ gross: 0 }],
      lines: [{ gross: 0, listingId: 1 }],
      modifiers: [],
    },
    id: "zero",
  },
  {
    basis: {
      charges: [{ gross: 333 }],
      lines: [{ gross: 1000, listingId: 1 }],
      modifiers: [],
    },
    id: "charge",
  },
];
/* jscpd:ignore-end */

/** The amount the charge event sets. It is odd, so a split of included tax
 * has a remainder. */
const REVISED_CHARGE_GROSS = 7;

/** The amount the charge_add event adds as a new charge. */
const ADDED_CHARGE_GROSS = 11;

type SettingEventId = `setting_${(typeof TAX_POLICIES)[number]["id"]}`;
/** The events that change the booking itself, each with a stale copy. */
type BookingAction = "save" | "refund" | "charge" | "charge_add";
type TaxEventId = SettingEventId | BookingAction | `${BookingAction}_stale`;

type BookingChange = (state: TaxMachineState, seen: number) => TaxState;
const changes: Record<BookingAction, BookingChange> = {
  charge: (state, seen) =>
    setTaxCharges(
      state.booking,
      [
        { gross: REVISED_CHARGE_GROSS },
        ...state.booking.assessment.basis.charges.slice(1),
      ],
      seen,
    ).after,
  charge_add: (state, seen) =>
    setTaxCharges(
      state.booking,
      [
        ...state.booking.assessment.basis.charges,
        { gross: ADDED_CHARGE_GROSS },
      ],
      seen,
    ).after,
  refund: (state, seen) => refundTax(state.booking, seen),
  save: (state, seen) => reassessTax(state.booking, state.setting, seen).after,
};

const taxEvent = (
  id: TaxEventId,
  run: (state: TaxMachineState) => TaxMachineState,
): MachineEvent<TaxMachineState, TaxEventId> => ({
  actor: "owner",
  id,
  labelKey: `schema.vat.edge.${id}`,
  movesMoney: false,
  run,
});

/** A stale form offers the revision before the stored one. */
const bookingEvent = (action: BookingAction, stale: boolean) =>
  taxEvent(stale ? `${action}_stale` : action, (state) => {
    const seen = state.booking.revision - Number(stale);
    return { ...state, booking: changes[action](state, seen) };
  });

export const TAX_EVENTS: readonly MachineEvent<TaxMachineState, TaxEventId>[] =
  [
    ...TAX_POLICIES.map(({ id, policy }) =>
      taxEvent(`setting_${id}`, (state) => ({ ...state, setting: policy })),
    ),
    ...[false, true].flatMap((stale) => [
      bookingEvent("save", stale),
      bookingEvent("refund", stale),
      bookingEvent("charge", stale),
      bookingEvent("charge_add", stale),
    ]),
  ];

export const TAX_NODES: readonly MachineNode<TaxMachineState, TaxNodeId>[] =
  TAX_STATE_KINDS.map((kind) => ({
    id: kind,
    reps: TAX_BASES.flatMap(({ id, basis }) =>
      TAX_POLICIES.flatMap((held) =>
        TAX_POLICIES.flatMap((setting) =>
          [0, 2].map((revision) =>
            machineRep(`${id}/${held.id}/${setting.id}/${revision}`, {
              booking: {
                assessment: assessTax(basis, held.policy),
                kind,
                revision,
              },
              setting: setting.policy,
            }),
          ),
        ),
      ),
    ),
  }));
