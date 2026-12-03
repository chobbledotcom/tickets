/**
 * "Linked items" checkbox lists: one checkbox per linkable item, grouped by
 * item type.
 *
 * Checked items sort to the front, so the current selection is visible at a
 * glance. Deactivated items sort to the end, but a checked deactivated item
 * still leads, as any linked item does.
 */

import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { CheckboxLabel } from "#templates/components/aggregate-sections.tsx";

export type LinkedItemOption = {
  /** The refusal that blocks this item from joining, or null/absent when it
   *  can. A blocked item renders disabled with the why beneath its label. */
  blocked?: string | null;
  /** Deactivated items render muted at the end of their row. */
  active: boolean;
  checked: boolean;
  label: string;
  value: string;
};

export type LinkedItemGroup = {
  /** Plural type name shown before the row, e.g. t("terms.listings"). */
  label: string;
  options: readonly LinkedItemOption[];
};

/** Builds the heading from the linked count and the lowercased type name
 * (`type` is null for a multi-type list). Pass a custom one to change the
 * wording — e.g. an "Add {type}:" picker heading with no count. */
export type LinkedItemsHeading = (args: {
  count: number;
  type: string | null;
}) => Child;

/** The disclosure that reveals the options past the initial block. `columns`
 *  is both the block size and the grid width. `minimum` is the smallest first
 *  block and defaults to `columns`. */
export type LinkedItemsMore = {
  columns: number;
  label: (type: string) => Child;
  minimum?: number | undefined;
};

/** A sentence below the grid heading, for example the linked count. */
export type LinkedItemsNote = (count: number) => Child;

/** Map plain `{id, name, active}` rows plus the set of linked ids into checkbox
 * options — the shared shape every simple (id-valued) caller feeds the list. */
export const toLinkedItemOptions = (
  options: readonly { active: boolean; id: number; name: string }[],
  selectedIds: Iterable<number>,
): LinkedItemOption[] => {
  const selected = new Set(selectedIds);
  return options.map((option) => ({
    active: option.active,
    checked: selected.has(option.id),
    label: option.name,
    value: String(option.id),
  }));
};

const defaultHeading: LinkedItemsHeading = ({ count, type }) =>
  type === null
    ? t("linked_items.heading", { count })
    : t("linked_items.heading_typed", { type });

/** Stable partition: options matching `keep` first, the rest after, each half
 * in its original order. The one ordering primitive both sorts below share. */
const matchingFirst =
  (keep: (option: LinkedItemOption) => boolean) =>
  (options: readonly LinkedItemOption[]): LinkedItemOption[] => [
    ...options.filter(keep),
    ...options.filter((option) => !keep(option)),
  ];

/** Deactivated options sort to the end of their row (rendered muted). */
const activeFirst = matchingFirst((option) => option.active);

/** The already-linked (checked) options lead, keeping every option's relative
 * order otherwise. Applied over {@link activeFirst}, so the displayed order is:
 * linked first, then within each half active-before-muted. */
const selectedFirst = matchingFirst((option) => option.checked);

const countLinked = (groups: readonly LinkedItemGroup[]): number =>
  groups.flatMap((group) => group.options).filter((option) => option.checked)
    .length;

const optionCheckboxes =
  (name: string, order: "linked-first" | "as-listed" = "linked-first") =>
  (options: readonly LinkedItemOption[]): JSX.Element[] =>
    (order === "linked-first"
      ? selectedFirst(activeFirst(options))
      : options
    ).map((option) => (
      <span class="linked-item-title" title={option.label}>
        <CheckboxLabel
          checked={option.checked || undefined}
          className={option.active ? undefined : "muted"}
          {...(option.blocked ? { disabled: true } : {})}
          label={option.label}
          name={name}
          value={option.value}
        >
          {option.blocked && <small class="muted">{option.blocked}</small>}
        </CheckboxLabel>
      </span>
    ));
/** One type's grid: its heading, the options it shows at first, and the
 *  button that reveals the rest. */
const LinkedItemsGridGroup = ({
  checkboxes,
  group,
  leading,
  more,
}: {
  checkboxes: (options: readonly LinkedItemOption[]) => JSX.Element[];
  group: LinkedItemGroup;
  leading?: Child | undefined;
  more?: LinkedItemsMore | undefined;
}): JSX.Element => {
  const selected = group.options.filter((option) => option.checked);
  const unselected = group.options.filter((option) => !option.checked);
  const fillCount =
    more === undefined
      ? 0
      : Math.max(
          more.minimum ?? more.columns,
          Math.ceil(selected.length / more.columns) * more.columns,
        ) - selected.length;
  const visibleOptions =
    more === undefined
      ? group.options
      : [...selected, ...unselected.slice(0, fillCount)];
  const hiddenOptions = more === undefined ? [] : unselected.slice(fillCount);
  return (
    <section>
      <h3>{group.label}</h3>
      {leading}
      <div class="checkboxes linked-items-options">
        {checkboxes(visibleOptions)}
      </div>
      {hiddenOptions.length > 0 && more !== undefined ? (
        <details class="linked-items-more">
          <summary>{more.label(group.label)}</summary>
          <div class="checkboxes linked-items-options">
            {checkboxes(hiddenOptions)}
          </div>
        </details>
      ) : null}
    </section>
  );
};

export const LinkedItemsCheckboxes = ({
  groups,
  name,
  heading = defaultHeading,
  layout = "rows",
  leading,
  more,
  note,
}: {
  groups: readonly LinkedItemGroup[];
  /** The checkbox input name shared by every option. */
  name: string;
  /** Override the default "Linked …" heading wording. */
  heading?: LinkedItemsHeading | undefined;
  /** Each type becomes a heading, and its tick boxes sit in a three-column
   *  grid. Defaults to one row per type. */
  layout?: "rows" | "grid" | undefined;
  /** Rendered inside a single-type list, before its checkboxes (e.g. a
   * "select all" toggle). */
  leading?: Child | undefined;
  /** In the grid layout, start with the checked options, then add unchecked
   *  options newest-first until the count is a multiple of `columns`. The rest
   *  stay hidden in a disclosure whose summary `label(type)` supplies. */
  more?: LinkedItemsMore | undefined;
  /** Rendered below the grid heading. */
  note?: LinkedItemsNote | undefined;
}): JSX.Element => {
  const withOptions = groups.filter((group) => group.options.length > 0);
  const checkboxes = optionCheckboxes(name);
  const count = countLinked(withOptions);
  const only = withOptions.length === 1 ? withOptions[0] : undefined;
  const allTypesHeading = (): JSX.Element => (
    <p>
      <strong>{heading({ count, type: null })}</strong>
    </p>
  );
  if (layout === "grid") {
    const gridCheckboxes = optionCheckboxes(name, "as-listed");
    return (
      <div class="linked-items-editor">
        <div class="linked-items-heading">
          <h2>{heading({ count, type: null })}</h2>
          {note?.(count)}
        </div>
        <div class="linked-items-grid">
          {withOptions.map((group) => (
            <LinkedItemsGridGroup
              checkboxes={gridCheckboxes}
              group={group}
              leading={group === only ? leading : undefined}
              more={more}
            />
          ))}
        </div>
      </div>
    );
  }
  if (only) {
    return (
      <fieldset class="checkboxes">
        <strong>{heading({ count, type: only.label.toLowerCase() })}</strong>
        {leading}
        {checkboxes(only.options)}
      </fieldset>
    );
  }
  return (
    <>
      {allTypesHeading()}
      <ul class="linked-items">
        {withOptions.map((group) => (
          <li class="checkboxes">
            <strong>{group.label}:</strong>
            {checkboxes(group.options)}
          </li>
        ))}
      </ul>
    </>
  );
};
