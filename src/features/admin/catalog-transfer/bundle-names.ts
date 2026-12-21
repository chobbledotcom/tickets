/**
 * The name checks every bundle item shares. The failure collector here is the
 * one the validation phases report through. It holds one entry per failing
 * item and names every reason found for it.
 */

import {
  type CatalogNameIndex,
  loadCatalogNameIndex,
} from "#db/name-registry.ts";
import { lazyRef, mapNotNullish } from "#fp";
import { t } from "#i18n";
import type { CatalogBundle } from "#shared/catalog-transfer/schema.ts";
import { matchKey } from "#shared/keys.ts";
import {
  fieldsTooLongErrorOrNull,
  NAME_FIELD,
} from "#shared/rest/field-caps.ts";
import { seenBefore } from "#shared/seen-before.ts";
import type { BundleFailure } from "./bundle-plan.ts";
import { nameTakenError } from "./import-listing.ts";

/** Collects one entry per failing item, naming every reason found for it. */
export const failureCollector = () => {
  const byItem = new Map<string, string[]>();
  const [status, refuseAs] = lazyRef<number | undefined>(() => undefined);
  const failItem = (item: string, reason: string, code?: number): void => {
    if (code !== undefined) refuseAs(code);
    const reasons = byItem.get(item);
    if (reasons === undefined) {
      // single-assignment-ignore: collector accumulates validation failures across phases
      byItem.set(item, [reason]);
      return;
    }
    if (!reasons.includes(reason)) {
      // single-assignment-ignore: collector appends distinct reasons per item
      reasons.push(reason);
    }
  };
  return {
    failIf: (item: string, reason: string | null): void => {
      if (reason !== null) failItem(item, reason);
    },
    failItem,
    get failures(): BundleFailure[] {
      return [...byItem].map(([item, reasons]) => ({ item, reasons }));
    },
    hasFailed: (item: string): boolean => byItem.has(item),
    status,
  };
};

export type FailureCollector = ReturnType<typeof failureCollector>;

/** The document's name indexes and the site's name index, as the name checks
 * left them. */
export type ItemNameIndexes = {
  groupIndexByName: Map<string, number>;
  listingIndexByName: Map<string, number>;
  siteIndex: CatalogNameIndex;
};

/** The name checks every item shares. The name is unique inside the document
 * (one namespace for listings and groups) and inside the site's length cap.
 * No row on the site holds it. A listing that assigns a built site never
 * imports. */
export const checkItemNames = async (
  bundle: CatalogBundle,
  fail: FailureCollector,
): Promise<ItemNameIndexes> => {
  const duplicateNameMessage = (name: string): string =>
    `A bundle can't hold two items named "${name}" — rename one of them.`;
  const isDuplicate = seenBefore();
  const indexNames = (names: readonly string[]): Map<string, number> =>
    new Map(
      mapNotNullish((name: string): string | null => {
        const key = matchKey(name);
        if (isDuplicate(key)) {
          fail.failItem(name, duplicateNameMessage(name));
          return null;
        }
        return key;
      })(names).map((key, index): [string, number] => [key, index]),
    );
  const listingIndexByName = indexNames(
    bundle.listings.map((body) => body.listing.name),
  );
  const groupIndexByName = indexNames(
    bundle.groups.map((body) => body.group.name),
  );

  const siteIndex = await loadCatalogNameIndex();
  // The bundle inserts its rows directly, so the record's length check never
  // runs. The name phase reports a taken name before its length.
  const checkName = (name: string): void => {
    const key = matchKey(name);
    if (siteIndex.listing.has(key) || siteIndex.group.has(key)) {
      fail.failItem(name, nameTakenError(name), 409);
    } else {
      fail.failIf(name, fieldsTooLongErrorOrNull([NAME_FIELD], { name }));
    }
  };
  for (const body of bundle.listings) {
    // A built-site plan never imports, whatever its name — the same refusal
    // the single import raises before its name checks.
    fail.failIf(
      body.listing.name,
      body.listing.assignBuiltSite
        ? t("catalog_transfer.site_plan_listing_refused", {
            name: body.listing.name,
          })
        : null,
    );
    checkName(body.listing.name);
  }
  for (const body of bundle.groups) {
    checkName(body.group.name);
  }
  return { groupIndexByName, listingIndexByName, siteIndex };
};
