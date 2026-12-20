// effects: pure
/** The fields one writer cannot set, from the site's features, demo mode,
 *  and the writer's role. Every write and every page form reads this one
 *  answer. */

import { pick } from "@std/collections/pick";
import { identity } from "#fp";
import { isDemoMode } from "#shared/demo/mode.ts";
import { withoutKeys } from "#shared/fp-records.ts";
import {
  type ClosedFields,
  closedFields,
  FIELD_FEATURES,
  featureClosedKeys,
  type KeyAccess,
  type WriteAccess,
} from "#shared/rest/field-specs.ts";
import { siteFeatures } from "#shared/site-features.ts";
import type { AdminLevel } from "#types";

/** The features of this site that a field can need. */
const fieldFeatures = (): WriteAccess["features"] =>
  pick(siteFeatures(), FIELD_FEATURES);

/** What a writer of this level can set on this site now. */
export const writeAccessFor = (
  adminLevel: AdminLevel | undefined,
): WriteAccess => ({
  features: fieldFeatures(),
  locks: {
    demo: isDemoMode(),
    editor: adminLevel === "editor",
    nonOwner: adminLevel !== "owner",
  },
});

/** The fields that a writer of this level cannot set on this site now. */
export const closedFieldsFor = (
  fields: readonly KeyAccess[],
  adminLevel: AdminLevel | undefined,
): ClosedFields => closedFields(fields, writeAccessFor(adminLevel));

/** The list header and every row must use the same feature snapshot. */
export const fieldProjection = (
  fields: readonly KeyAccess[],
  privateKeys: readonly string[] = [],
) => {
  const features = fieldFeatures();
  const hidden = [...featureClosedKeys(fields, features), ...privateKeys];
  const project = hidden.length === 0 ? identity : withoutKeys(new Set(hidden));
  return { features, project };
};
