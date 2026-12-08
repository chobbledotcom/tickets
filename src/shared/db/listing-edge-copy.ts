import type { TxScope } from "#db/client.ts";
import { edgePackageMembershipsTx } from "#db/listing-edge-write.ts";
import { linkIdsOf, listingChildren } from "#db/listing-parents.ts";
import { currentEdgeBookingFactsTx } from "#db/listing-relationship-validation.ts";
import { requiredMapValue, unique } from "#fp";
import { t } from "#i18n";
import { childSelectionError } from "#shared/listing-parents-rules.ts";
import {
  packageChildEdgeConflict,
  packageChildEdgeErrorOrNull,
} from "#shared/package-membership.ts";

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
  const addedChildren = new Set<number>();
  const warnings = new Set<string>();

  const hasChildren = (id: number): boolean =>
    (accepted.get(id) ?? requiredMapValue(links.childIdsByParent, id)).length >
    0;
  const hasParent = (id: number): boolean =>
    addedChildren.has(id) ||
    requiredMapValue(links.parentIdsByChild, id).some(
      (parent) => !accepted.has(parent),
    );

  for (const [id, children] of plans) {
    const parent = facts.listings.get(id);
    const error = parent
      ? childSelectionError(parent, children, facts, hasParent(id), hasChildren)
      : t("error.listing_deleted");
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
      // single-assignment-ignore: Later parents must see these accepted children.
      for (const child of children) addedChildren.add(child);
    }
  }
  await listingChildren.setIdsByKeysTx(tx, accepted);
  return [...warnings];
};
