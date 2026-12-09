/**
 * Cross-table slug uniqueness. A slug must be unique across **listings,
 * groups, and site_pages**. The three share the public URL namespace and the
 * same blind-index hash, so all three entity validators delegate here.
 * Centralising it closes the one-directional gap where a per-entity check
 * looked at a subset. Without it, a later listing or group can reuse a page's
 * slug, or the reverse.
 */

import { hmacHash, hmacHashSync } from "#crypto/hashing.ts";
import type { BlindIndex } from "#crypto/sealed.ts";
import {
  type IndexedWrites,
  indexedWrites,
  type UnclaimedIndex,
  unclaimedIndexCondition,
} from "#db/blind-index-writes.ts";
import { queryBatch, rowExists } from "#db/client.ts";
import { type RecordChanges, recordsOf } from "#db/record-table.ts";
import { equal, named } from "#db/select/expression.ts";
import type { DecodedRowOf, TableHandle } from "#db/select/tables.ts";
import {
  contentValues,
  type SluggedContentInput,
} from "#db/slugged-content-input.ts";
import { type SqlStatement, sql, sqlList, sqlName } from "#db/sql.ts";
import { range } from "#fp";
import {
  generateSlug,
  generateUniqueSlug,
  type SlugWithIndex,
} from "#shared/slug.ts";
import type { SitePageItemType } from "#types";

/** The slug-owning tables (plural form, one per {@link SitePageItemType}). */
export type SlugTable = "listings" | "groups" | "site_pages";

/** Exhaustive {@link SitePageItemType} → {@link SlugTable} map. Adding a new
 *  slug-owning entity to {@link SitePageItemTypeSchema} forces a row here (a
 *  compile error). The cross-table uniqueness check then cannot miss the new
 *  table the way a hand-listed `SlugTable[]` can. */
const SLUG_TABLE_BY_TYPE: Record<SitePageItemType, SlugTable> = {
  group: "groups",
  listing: "listings",
  page: "site_pages",
};

const SLUG_TABLES: readonly SlugTable[] = Object.values(SLUG_TABLE_BY_TYPE);

/** A unique random slug for an entity whose slugs share this blind index. */
export const generateUniqueEntitySlug = (
  isTaken: (slug: string) => Promise<boolean>,
): Promise<SlugWithIndex<BlindIndex>> => generateUniqueSlug(hmacHash, isTaken);

/** The one row that keeps its own slug: the entity being edited. */
type SlugExclusion = { table: SlugTable; id: number };

/** Atomic availability condition for the shared listing/group/page namespace. */
export const unclaimedSiteSlugCondition = (
  slugIndex: BlindIndex,
  exclude?: SlugExclusion,
): SqlStatement =>
  unclaimedIndexCondition(
    "slug_index",
    slugIndex,
    SLUG_TABLES.map((table) => ({
      ...(exclude?.table === table ? { excludeId: exclude.id } : {}),
      table,
    })),
  );

/** The content tables whose rows own a slug and its blind index. */
export type SluggedTable = "news_posts" | "site_pages";

/** The read of the whole row whose slug has this blind index, or null when no
 *  row has it. */
export const rowBySlugIndex =
  <Name extends SluggedTable>(table: TableHandle<Name>) =>
  (slugIndex: BlindIndex): Promise<DecodedRowOf<Name> | null> =>
    recordsOf(table).findWhere(() =>
      equal(named<string>(`${table.singular}.slug_index`), slugIndex),
    );

/** Conditional writes for a slugged content table. The blind index is the
 * hash of the slug, and a held slug answers `slugTaken`. An update writes the
 * shared content fields of its input, and the columns of the table's own
 * fields that `ownColumns` gives. */
export const freshSlugIndexWrites = <
  Name extends SluggedTable,
  Input extends Required<SluggedContentInput>,
>(
  table: TableHandle<Name>,
  unclaimed: UnclaimedIndex,
  ownColumns: (input: Input) => RecordChanges<Name>,
): IndexedWrites<Name, Input, "slugTaken"> =>
  indexedWrites({
    columns: (input: Input) => ({
      ...contentValues(input),
      ...ownColumns(input),
    }),
    index: {
      field: "slugIndex",
      of: (input: Input) => hmacHash(input.slug),
      taken: "slugTaken",
      unclaimed,
    },
    table,
  });

/**
 * Is `slug` already used by any listing, group, or page? `exclude` skips one row
 * (the entity being edited) so it can keep its own slug.
 */
export const isSlugTakenAnywhere = async (
  slug: string,
  exclude?: SlugExclusion,
): Promise<boolean> => {
  const slugIndex = await hmacHash(slug);
  const available = unclaimedSiteSlugCondition(slugIndex, exclude);
  return !(await rowExists(sql`SELECT 1 WHERE ${available}`));
};

/** One batch checks the shared public URL namespace for all candidates. */
const anySlugHeld = async (
  indexes: readonly BlindIndex[],
): Promise<boolean> => {
  const candidates = sqlList(indexes);
  const results = await queryBatch(
    SLUG_TABLES.map(
      (table) =>
        sql`SELECT 1 FROM ${sqlName(table)} WHERE slug_index IN (${candidates}) LIMIT 1`,
    ),
  );
  return results.some((result) => result.rows.length > 0);
};

/** Give each new row a distinct slug that no listing, group, or page holds. */
export const freshSlugs = async (
  count: number,
  candidate: () => string = generateSlug,
): Promise<SlugWithIndex<BlindIndex>[]> => {
  if (count === 0) return [];
  for (const _attempt of range(0, 10)) {
    const slugs = Array.from({ length: count }, () => {
      const slug = candidate();
      return { slug, slugIndex: hmacHashSync(slug) };
    });
    const indexes = slugs.map(({ slugIndex }) => slugIndex);
    if (new Set(indexes).size === count && !(await anySlugHeld(indexes))) {
      return slugs;
    }
  }
  throw new Error("Failed to generate unique slugs after 10 attempts");
};

/** `isSlugTakenAnywhere` for the rows one entity can edit — a listing edit must
 * not trip on its own group's slug, and vice-versa. */
export const slugTakenIn =
  (table: SlugTable) =>
  (slug: string, excludeId?: number): Promise<boolean> =>
    isSlugTakenAnywhere(slug, excludeId ? { id: excludeId, table } : undefined);
