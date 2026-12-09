import type { TxScope } from "#db/client.ts";
import { edgePackageMembershipsTx } from "#db/listing-edge-write.ts";
import {
  linkIdsOf,
  listingChildren,
  listingIdsWithLinks,
} from "#db/listing-parents.ts";
import { currentEdgeBookingFactsTx } from "#db/listing-relationship-validation.ts";
import { requiredMapValue, unique } from "#fp";
import { t } from "#i18n";
import { childSelectionError } from "#shared/listing-parents-rules.ts";
import {
  packageChildEdgeConflict,
  packageChildEdgeErrorOrNull,
} from "#shared/package-membership.ts";

/** Each replacement removes one parent from its old children and adds one
 * to its new children. The stored counts stay on the transaction snapshot. */
const changeParentCounts = (
  changes: Map<number, number>,
  children: readonly number[],
  delta: -1 | 1,
): void => {
  for (const id of children) {
    // single-assignment-ignore: Accumulate accepted edges before the batch write.
    changes.set(id, (changes.get(id) ?? 0) + delta);
  }
};

/** Each accepted set replaces one parent's links. Later checks must see the
 * earlier decisions, even though the transaction writes all the sets at once. */
export const copyGroupChildSetsTx = async (
  tx: TxScope,
  plans: ReadonlyMap<number, number[]>,
): Promise<string[]> => {
  if (plans.size === 0) return [];
  const ids = unique([...plans.keys(), ...[...plans.values()].flat()]);
  const links = await linkIdsOf(ids, tx);
  const facts = await currentEdgeBookingFactsTx(tx, ids);
  const packages = await edgePackageMembershipsTx(tx, ids);
  const accepted = new Map<number, number[]>();
  const parentChanges = new Map<number, number>();
  const warnings = new Set<string>();

  // A clone of a source parent cannot also be a remapped child. If a plan
  // names that clone directly, its source or outside parent retains the link.
  const parents = listingIdsWithLinks(links.childIdsByParent);

  for (const [id, children] of plans) {
    const parent = facts.listings.get(id);
    if (!parent) {
      // single-assignment-ignore: Keep the first occurrence of each warning.
      warnings.add(t("error.listing_deleted"));
      continue;
    }
    const storedParents = requiredMapValue(links.parentIdsByChild, id);
    const parentCount = storedParents.length + (parentChanges.get(id) ?? 0);
    const error = childSelectionError(
      parent,
      children,
      facts,
      parentCount > 0,
      (childId) => parents.has(childId),
    );
    const warning =
      error ??
      packageChildEdgeErrorOrNull(
        await packageChildEdgeConflict(
          children,
          () => packages.hidden.has(id),
          () => children.some((child) => packages.members.has(child)),
        ),
      );
    if (warning) {
      // single-assignment-ignore: Keep the first occurrence of each warning.
      warnings.add(warning);
    } else {
      // single-assignment-ignore: Record this parent's accepted replacement once.
      accepted.set(id, children);
      const previous = requiredMapValue(links.childIdsByParent, id);
      changeParentCounts(parentChanges, previous, -1);
      changeParentCounts(parentChanges, children, 1);
    }
  }
  await listingChildren.setIdsByKeysTx(tx, accepted);
  return [...warnings];
};
