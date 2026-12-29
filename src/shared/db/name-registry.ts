/**
 * A name must be unique across **both** tables. A listing cannot share one
 * with another listing *or* with a group. That is what lets catalog transfer
 * reference either by name alone. Names are stable across installs, ids are not.
 *
 * Names are field-level encrypted with no blind index, so this matches in
 * memory over the already-cached sets and never queries them. The catalog is
 * bounded and admin-scale, so the scan is cheap and needs no schema column.
 */

import { readPage } from "#db/fill-together.ts";
import { groups } from "#db/groups.ts";
import { allListingsPart } from "#db/listings/records.ts";
import { groupToMap, mapNotNullish } from "#fp";
import { matchKey } from "#shared/keys.ts";
import type { Group, ListingWithCount, SitePageItemType } from "#types";

/** The two entity kinds that share the catalog name namespace. Derived from
 *  {@link SitePageItemType} by excluding `"page"`, which never joins name
 *  uniqueness. Adding a new slug-owning entity causes a compile error against
 *  the canonical type. */
export type NamedEntityKind = Exclude<SitePageItemType, "page">;

/** One entity that owns a name — used to exclude the row being edited from its
 * own uniqueness check. */
export type NameOwner = { kind: NamedEntityKind; id: number };

/** Normalised-name → ids for one entity kind. A name maps to several ids only on
 * legacy data that predates the uniqueness rule (new writes cannot create one). */
export type NameIndex = Map<string, number[]>;

/** Build a {@link NameIndex} from decrypted `{id, name}` rows, dropping empty
 * names (an unnamed row never participates in uniqueness or name lookup). */
const buildIndex = (
  entities: ReadonlyArray<{ id: number; name: string }>,
): NameIndex => {
  const keyed = mapNotNullish((entity: { id: number; name: string }) => {
    const key = matchKey(entity.name);
    return key === "" ? null : ({ id: entity.id, key } as const);
  })(entities);
  return groupToMap(
    (entry: { id: number; key: string }) => entry.key,
    (entry) => entry.id,
  )(keyed);
};

/** Both entity kinds' name indexes, loaded once so an import can resolve every
 * parent/group/member reference against a single snapshot. */
export type CatalogNameIndex = {
  listing: NameIndex;
  group: NameIndex;
};

/** The decrypted catalog pair — every listing and every group — that name
 *  resolution and the public URL lists share. */
export const loadCatalogPair = async (): Promise<
  [ListingWithCount[], Group[]]
> => {
  const { allGroups, listings } = await readPage({
    allGroups: groups.allPart(),
    listings: allListingsPart(),
  });
  return [listings, allGroups];
};

/** Load the listing and group name indexes from the (cached) decrypted catalog. */
export const loadCatalogNameIndex = async (): Promise<CatalogNameIndex> => {
  const [listings, allGroups] = await loadCatalogPair();
  return { group: buildIndex(allGroups), listing: buildIndex(listings) };
};

/** The result of resolving a single name against a {@link NameIndex}: the unique
 * id, or the reason resolution failed. `ambiguous` only occurs on legacy
 * duplicate-named data. Both reasons yield an intelligible import error. */
export type NameMatch =
  | { ok: true; id: number }
  | { ok: false; reason: "missing" | "ambiguous" };

/** Resolve one name to its unique owning id within a single entity kind. */
export const matchName = (index: NameIndex, name: string): NameMatch => {
  const [first, second] = index.get(matchKey(name)) ?? [];
  if (first === undefined) return { ok: false, reason: "missing" };
  if (second !== undefined) return { ok: false, reason: "ambiguous" };
  return { id: first, ok: true };
};

/**
 * Is `name` already used by any listing or group? `exclude` skips one row (the
 * entity being edited) so it keeps its own name. An empty/whitespace name is
 * never "taken" — the required-field validation handles blank names, and an
 * unnamed legacy row must not block every new save.
 */
export const isNameTakenAnywhere = async (
  name: string,
  exclude?: NameOwner,
): Promise<boolean> => {
  const key = matchKey(name);
  if (key === "") return false;
  const { group, listing } = await loadCatalogNameIndex();
  const ownedByOther = (index: NameIndex, kind: NamedEntityKind): boolean =>
    (index.get(key) ?? []).some(
      (id) => !(exclude && exclude.kind === kind && exclude.id === id),
    );
  return ownedByOther(listing, "listing") || ownedByOther(group, "group");
};
