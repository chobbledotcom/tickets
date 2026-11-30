/** The entries of `FIELD_KINDS`, and the field their tests ask about. */

import { FIELD_KINDS } from "#shared/rest/field-kinds.ts";
import type { FieldKind, FieldSpec } from "#shared/rest/field-specs.ts";

export type Entry = (typeof FIELD_KINDS)[FieldKind];

export const ENTRIES: [FieldKind, Entry][] = Object.entries(FIELD_KINDS).map(
  ([kind, entry]) => [kind as FieldKind, entry],
);

/** One field of the kind, keyed "boxName". */
export const boxOf = (
  kind: FieldKind,
  facts: Partial<FieldSpec> = {},
): FieldSpec => ({ key: "boxName", kind, ...facts });
