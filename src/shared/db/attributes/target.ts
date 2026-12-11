// effects: pure
/**
 * What an attribute option is set on, and where an attribute is offered.
 *
 * A link names the kind of record that selected an option and which one of
 * that kind. The naming and the SQL come from the shared record-target
 * vocabulary. An attribute's scope names the kinds of record that can select
 * its options.
 */

import * as v from "valibot";
import { defineRecordTarget, type RecordTargets } from "#db/record-target.ts";
import { STOCK_TARGETS, StockTargetKindSchema } from "#shared/stock/targets.ts";

/** The kinds of record that can select an attribute option. The stored values
 *  are checked against this list. */
const AttributeTargetKindSchema = v.picklist([
  "listing",
  ...StockTargetKindSchema.options,
]);

export const ATTRIBUTE_TARGET_KINDS = AttributeTargetKindSchema.options;

export type AttributeTargetKind = v.InferOutput<
  typeof AttributeTargetKindSchema
>;

/** Where an attribute is offered: one kind of record, or every kind. */
export const ATTRIBUTE_SCOPES = [
  "listing",
  ...StockTargetKindSchema.options.map(
    (kind) => STOCK_TARGETS[kind].attributeScope,
  ),
  "all",
] as const;

export type AttributeScope = (typeof ATTRIBUTE_SCOPES)[number];

export const AttributeScopeSchema = v.picklist(ATTRIBUTE_SCOPES);

/** The scope a new attribute gets. */
export const DEFAULT_ATTRIBUTE_SCOPE: AttributeScope = "listing";

/** How to name and ask for the records that select attribute options. */
export const attributeTargets: RecordTargets<AttributeTargetKind> =
  defineRecordTarget({
    columns: { id: "entity_id", kind: "entity_type" },
    kinds: ATTRIBUTE_TARGET_KINDS,
  });

/** The scope that offers an attribute to one kind of record only. */
const scopeOf = (kind: AttributeTargetKind): AttributeScope =>
  kind === "listing" ? kind : STOCK_TARGETS[kind].attributeScope;

/** The scopes that offer an attribute to one kind of record. */
export const scopesOffering = (
  kind: AttributeTargetKind,
): readonly AttributeScope[] => [scopeOf(kind), "all"];

/** The kinds of record a scope offers an attribute to. */
export const kindsOfferedBy = (scope: AttributeScope): AttributeTargetKind[] =>
  ATTRIBUTE_TARGET_KINDS.filter(
    (kind) => scope === "all" || scope === scopeOf(kind),
  );
