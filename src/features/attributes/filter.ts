// effects: pure
import * as v from "valibot";
import { byId, filter, flatMap, map, mapNotNullish, pipe } from "#fp";
import { t } from "#i18n";
import type { FilterBarOption } from "#shared/filter/bar.ts";
import { mapGroupedRows } from "#shared/fp/records.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { paramOr, readSearchParams } from "#shared/validation/params.ts";
import { parseOrNull } from "#shared/validation/parse.ts";
import type { AttributeOption, AttributeWithOptions } from "./db.ts";

type SortableById = {
  id: number;
  sortOrder: number;
};

type AttributeFilterOption = Pick<AttributeOption, "id" | "sortOrder" | "text">;

export type AttributeFilterGroup = SortableById & {
  name: string;
  options: AttributeFilterOption[];
};

export type SelectedAttributeFilters = Map<number, number>;

/** The attributes that each record selected, keyed by the id of the record.
 *  One map holds records of one kind. */
type AttributesByRecord = ReadonlyMap<number, AttributeWithOptions[]>;

/** The prefix of every attribute filter query parameter. */
export const ATTRIBUTE_PREFIX = "attribute_";

/** The query-param name for one attribute id. */
export const attributeFilterParam = (attributeId: number): string =>
  `${ATTRIBUTE_PREFIX}${attributeId}`;

/** Parse `attribute_<id>` strictly in canonical decimal form so keys like
 *  `attribute_01` cannot alias `attribute_1`. */
const CanonicalAttributeKeySchema = v.pipe(
  v.string(),
  v.regex(/^attribute_[1-9]\d*$/),
  v.transform((key) => Number(key.slice(ATTRIBUTE_PREFIX.length))),
  v.safeInteger(),
);

/** The attribute id a canonical `attribute_<id>` key names, or null when the
 *  key is not one. */
export const attributeIdFromKey = (key: string): number | null =>
  parseOrNull(CanonicalAttributeKeySchema, key);

/** The options of one attribute bar: "All" plus each option of the group. */
export const attributeFilterBarOptions = (
  filterGroup: AttributeFilterGroup,
  activeFilters: SelectedAttributeFilters,
  hrefFor: (attributeId: number, optionId: number | null) => string,
): FilterBarOption[] => [
  {
    active: !activeFilters.has(filterGroup.id),
    href: hrefFor(filterGroup.id, null),
    label: t("attributes.filter.all"),
  },
  ...filterGroup.options.map((option) => ({
    active: activeFilters.get(filterGroup.id) === option.id,
    href: hrefFor(filterGroup.id, option.id),
    label: option.text,
  })),
];

/** Query entries for a set of selected attribute filters, sorted by attribute id. */
export const attributeFilterParams = (
  selected: SelectedAttributeFilters,
): [string, string][] =>
  [...selected]
    .toSorted(([a], [b]) => a - b)
    .map(([attributeId, optionId]) => [
      attributeFilterParam(attributeId),
      String(optionId),
    ]);

// Order by sortOrder, then by id to break ties. Works for both attributes and
// their options — anything that carries a sortOrder and an id.
const bySortOrderThenId = <T extends SortableById>(left: T, right: T): number =>
  left.sortOrder - right.sortOrder || left.id - right.id;

const buildFilterGroup = (
  first: AttributeWithOptions,
  sameAttribute: AttributeWithOptions[],
): AttributeFilterGroup => {
  const optionsById = new Map(
    sameAttribute.flatMap((attribute) =>
      attribute.options.map(
        (option) =>
          [
            option.id,
            {
              id: option.id,
              sortOrder: option.sortOrder,
              text: option.text,
            },
          ] as const,
      ),
    ),
  );
  return {
    id: first.id,
    name: first.name,
    options: [...optionsById.values()].toSorted(bySortOrderThenId),
    sortOrder: first.sortOrder,
  };
};

/** The filter groups for some records: each attribute that one of them
 *  selected, with the options that they selected. */
export const attributeFilterGroupsFor = (
  recordIds: number[],
  attributesByRecord: AttributesByRecord,
): AttributeFilterGroup[] => {
  const attributes = recordIds.flatMap(
    (recordId) => attributesByRecord.get(recordId) ?? [],
  );
  return mapGroupedRows(
    attributes,
    (attribute) => attribute.id,
    (_id, first, sameAttribute) => buildFilterGroup(first, sameAttribute),
  )
    .filter((group) => group.options.length > 0)
    .toSorted(bySortOrderThenId);
};

export const selectedAttributeFiltersFromRequest = (
  request: Request,
  filters: AttributeFilterGroup[],
): SelectedAttributeFilters => {
  const schema = v.object(
    Object.fromEntries(
      filters.map((group) => [
        attributeFilterParam(group.id),
        paramOr(PositiveIntSchema, null),
      ]),
    ),
  );
  const parsed = readSearchParams(request, schema);
  const selected = mapNotNullish(
    (group: AttributeFilterGroup): readonly [number, number] | null => {
      const optionId = parsed[attributeFilterParam(group.id)] ?? null;
      return optionId !== null &&
        group.options.some((option) => option.id === optionId)
        ? [group.id, optionId]
        : null;
    },
  )(filters);
  return new Map(selected);
};

const selectedOptionIds = (
  attributes: AttributeWithOptions[] | undefined,
): Set<number> =>
  new Set(
    pipe(
      flatMap((attribute: AttributeWithOptions) =>
        map((option: AttributeOption) => option.id)(attribute.options),
      ),
    )(attributes ?? []),
  );

/** Keeps only the records that selected every chosen option. */
export const filterByAttributes =
  (
    selected: SelectedAttributeFilters,
    attributesByRecord: AttributesByRecord,
  ) =>
  <Item extends { id: number }>(records: Item[]): Item[] => {
    const required = [...selected.values()];
    if (required.length === 0) return records;
    return filter((record: Item) => {
      const recordOptions = selectedOptionIds(
        attributesByRecord.get(record.id),
      );
      return required.every((optionId) => recordOptions.has(optionId));
    })(records);
  };

/** Return a copy of `selected` with `attributeId` set to `optionId` or cleared. */
export const toggleAttributeFilter = (
  selected: SelectedAttributeFilters,
  attributeId: number,
  optionId: number | null,
): SelectedAttributeFilters =>
  optionId === null
    ? new Map([...selected].filter(([id]) => id !== attributeId))
    : new Map([...selected, [attributeId, optionId]]);

/** Faceted filter groups for `recordIds` under `selected` attribute choices.
 *  Each group offers options from records that match every other choice.
 *  Every offered option leads to a row, and active choices stay clearable. */
export const facetedAttributeFilterGroups = (
  recordIds: number[],
  selected: SelectedAttributeFilters,
  attributesByRecord: AttributesByRecord,
  catalog: readonly AttributeFilterGroup[] = [],
): AttributeFilterGroup[] => {
  if (selected.size === 0) {
    return attributeFilterGroupsFor(recordIds, attributesByRecord);
  }
  const records = recordIds.map((id) => ({ id }));
  const baseGroups = attributeFilterGroupsFor(recordIds, attributesByRecord);
  const catalogById = byId(catalog);
  const groupIds = new Set([
    ...baseGroups.map((group) => group.id),
    ...selected.keys(),
  ]);
  const facets = mapNotNullish(
    (groupId: number): AttributeFilterGroup | null => {
      const matched = filterByAttributes(
        toggleAttributeFilter(selected, groupId, null),
        attributesByRecord,
      )(records);
      const matchedGroup = attributeFilterGroupsFor(
        matched.map((row) => row.id),
        attributesByRecord,
      ).find((group) => group.id === groupId);
      if (matchedGroup !== undefined) return matchedGroup;
      if (!selected.has(groupId)) return null;
      const stored = catalogById.get(groupId);
      return stored === undefined ? null : { ...stored, options: [] };
    },
  )(groupIds);
  return facets.toSorted(bySortOrderThenId);
};

/** Format each selected attribute filter as `"Name: Option"` when found in
 *  `groups`, or `fallback` when the attribute or option no longer exists. */
export const selectedAttributeWords = (
  selected: SelectedAttributeFilters,
  groups: readonly AttributeFilterGroup[],
  fallback: string,
): string[] =>
  [...selected].map(([attributeId, optionId]) => {
    const group = groups.find((row) => row.id === attributeId);
    const option = group?.options.find((row) => row.id === optionId);
    return group === undefined || option === undefined
      ? fallback
      : `${group.name}: ${option.text}`;
  });
