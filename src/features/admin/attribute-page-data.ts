// effects: pure
/**
 * View models for the attribute admin pages. They compute which records use an
 * attribute's options and how many records use each option.
 *
 * This module is pure — the route handlers fetch, these functions compute.
 */

import type { AttributeKindUse } from "#db/attribute-use.ts";
import type { AttributeTargetKind } from "#db/attributes/target.ts";
import type { AttributeOption } from "#db/attributes.ts";
import type { ListingOption } from "#db/listings/catalog.ts";
import { flatMap, groupToMap } from "#fp";

/** One record that has at least one of an attribute's options set. */
export type AttributeUseRow = ListingOption & {
  /** The option texts this record selected, in the attribute's option order. */
  readonly optionTexts: string[];
};

/** One usage section on an attribute detail or option edit page. */
export type AttributeUsageGroup = {
  readonly kind: AttributeTargetKind;
  readonly rows: AttributeUseRow[];
};

/** Build usage rows for one kind of record across the given options. */
const rowsForKind = (
  options: AttributeOption[],
  idsByOption: Map<number, number[]>,
  records: ListingOption[],
): AttributeUseRow[] => {
  const textsById = groupToMap(
    (entry: { id: number; text: string }) => entry.id,
    (entry) => entry.text,
  )(
    options.flatMap((option) =>
      (idsByOption.get(option.id) ?? []).map((id) => ({
        id,
        text: option.text,
      })),
    ),
  );
  return flatMap((record: ListingOption) => {
    const optionTexts = textsById.get(record.id);
    return optionTexts ? [{ ...record, optionTexts }] : [];
  })(records);
};

/** Build usage groups for every offered record kind across `options`. */
export const attributeUsageGroups = (
  options: AttributeOption[],
  uses: readonly AttributeKindUse[],
): AttributeUsageGroup[] =>
  uses.map(({ idsByOption, kind, records }) => ({
    kind,
    rows: rowsForKind(options, idsByOption, records),
  }));

/** Total records across all offered kinds that selected each option id. */
export const optionUsageCounts = (
  uses: readonly AttributeKindUse[],
): Map<number, number> => {
  const optionIds = new Set(
    uses.flatMap(({ idsByOption }) => [...idsByOption.keys()]),
  );
  return new Map(
    [...optionIds].map((optionId) => [
      optionId,
      uses.reduce(
        (total, { idsByOption }) =>
          total + (idsByOption.get(optionId)?.length ?? 0),
        0,
      ),
    ]),
  );
};
