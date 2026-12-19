/** The entries of `FIELD_KINDS`, and the field their tests ask about. */

import { FIELD_KINDS } from "#shared/rest/field-kinds.ts";
import type { FieldKind, FieldSpec } from "#shared/rest/field-specs.ts";

export type Entry = (typeof FIELD_KINDS)[FieldKind];

export const ENTRIES: [FieldKind, Entry][] = Object.entries(FIELD_KINDS).map(
  ([kind, entry]) => [kind as FieldKind, entry],
);

/** One field of the kind, keyed "boxName". A select needs choices, so it
 *  takes two unless the test gives its own. */
export const boxOf = (
  kind: FieldKind,
  facts: Record<string, unknown> = {},
): FieldSpec =>
  ({
    ...(kind === "select"
      ? {
          choices: [
            { label: "a", value: "a" },
            { label: "b", value: "b" },
          ],
        }
      : {}),
    key: "boxName",
    kind,
    ...facts,
  }) as FieldSpec;
