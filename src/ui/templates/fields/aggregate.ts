// effects: pure
/**
 * Aggregate fields — read-only counter columns trigger-maintained on listings,
 * modifiers, and answers. They surface on admin edit pages so an operator can
 * repair drift without a DB surgery.
 */

import { t } from "#i18n";
import type { Field } from "#shared/forms/field.ts";
import { wholeNumberFieldShape } from "#templates/fields/validators.ts";

export const aggregateIntegerField = (name: string, label: string): Field => ({
  label,
  min: 0,
  name,
  required: true,
  ...wholeNumberFieldShape(label),
});

type AggregateFieldSpec = {
  labelKey: string;
  name: string;
};

const buildAggregateFields = (specs: readonly AggregateFieldSpec[]): Field[] =>
  specs.map(({ labelKey, name }) => aggregateIntegerField(name, t(labelKey)));

/** The read-only aggregate field list for one counter group. */
const aggregateFieldsFor =
  (specs: readonly AggregateFieldSpec[]) => (): Field[] =>
    buildAggregateFields(specs);

/* jscpd:ignore-start -- static aggregate counter field specs, not code */
const LISTING_AGGREGATE_FIELDS = [
  { labelKey: "fields.listing.booked_quantity", name: "bookedQuantity" },
  { labelKey: "fields.listing.tickets_count", name: "ticketsCount" },
] as const satisfies readonly AggregateFieldSpec[];

const MODIFIER_AGGREGATE_FIELDS = [
  { labelKey: "fields.modifier.total_uses", name: "totalUses" },
  { labelKey: "fields.modifier.usage_count", name: "usageCount" },
] as const satisfies readonly AggregateFieldSpec[];
/* jscpd:ignore-end */

const ANSWER_AGGREGATE_FIELDS = [
  { labelKey: "fields.answer.times_selected", name: "timesSelected" },
] as const satisfies readonly AggregateFieldSpec[];

export const getListingAggregateFields = aggregateFieldsFor(
  LISTING_AGGREGATE_FIELDS,
);

export const getModifierAggregateFields = aggregateFieldsFor(
  MODIFIER_AGGREGATE_FIELDS,
);

export const getAnswerAggregateFields = aggregateFieldsFor(
  ANSWER_AGGREGATE_FIELDS,
);
