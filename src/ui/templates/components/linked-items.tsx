// effects: pure
/** Checkbox rows and grids for linked records. */

import { sumOf } from "#fp";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { AdminFieldset } from "#templates/components/admin-fieldset.tsx";
import { CheckboxLabel } from "#templates/components/aggregate-sections.tsx";
import type { LinkableItem, NamedRecord } from "#types";

export type LinkedItemOption = {
  /** The refusal that blocks this item from joining, or null/absent when it
   *  can. A blocked item renders disabled with the why beneath its label. */
  blocked?: string | null;
  /** Deactivated items render muted. */
  active: boolean;
  checked: boolean;
  label: string;
  value: string;
};

export type LinkedItemGroup = {
  /** Plural type name shown before the row, for example t("terms.listings"). */
  label: string;
  options: readonly LinkedItemOption[];
};

/** Builds the heading from the linked count and the lowercased type name
 * (`type` is null for a multi-type list). Pass a custom one to change the
 * wording, for example an "Add {type}:" picker heading with no count. */
type LinkedItemsHeading = (args: {
  count: number;
  type: string | null;
}) => Child;

export type LinkedItemsGridLabels = {
  heading: string;
  more: (type: string) => string;
  note: (count: number) => string;
};

/** Map plain `{id, name, active}` rows plus the set of linked ids into checkbox
 * options — the shared shape every simple (id-valued) caller feeds the list. */
export const toLinkedItemOptions = (
  options: readonly (LinkableItem | NamedRecord)[],
  selectedIds: Iterable<number>,
): LinkedItemOption[] => {
  const selected = new Set(selectedIds);
  return options.map((option) => ({
    active: "active" in option ? option.active : true,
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

/** Put linked (checked) options first while keeping each half in its original
 * order. Applied over {@link activeFirst}, so the displayed order is linked
 * first, then active before muted within each half. */
const selectedFirst = matchingFirst((option) => option.checked);

const countChecked = sumOf((option: LinkedItemOption) =>
  Number(option.checked),
);
const countLinked = sumOf((group: LinkedItemGroup) =>
  countChecked(group.options),
);

const optionCheckbox = (
  name: string,
  option: LinkedItemOption,
): JSX.Element => (
  <CheckboxLabel
    checked={option.checked}
    className={option.active ? undefined : "muted"}
    disabled={Boolean(option.blocked)}
    label={option.label}
    name={name}
    value={option.value}
  >
    {option.blocked && <small class="muted">{option.blocked}</small>}
  </CheckboxLabel>
);

const GridOptions = ({
  name,
  options,
}: {
  name: string;
  options: readonly LinkedItemOption[];
}): JSX.Element => (
  <div class="checkboxes linked-items-options">
    {options.map((option) => (
      <span class="linked-item-title" title={option.label}>
        {optionCheckbox(name, option)}
      </span>
    ))}
  </div>
);

const GridGroup = ({
  group,
  moreLabel,
  name,
}: {
  group: LinkedItemGroup;
  moreLabel: LinkedItemsGridLabels["more"];
  name: string;
}): JSX.Element => {
  const checked = activeFirst(group.options.filter((option) => option.checked));
  const unchecked = activeFirst(
    group.options.filter((option) => !option.checked),
  );
  const columns = 3;
  const firstCount = Math.max(6, Math.ceil(checked.length / columns) * columns);
  const fill = firstCount - checked.length;
  const remaining = unchecked.slice(fill);
  return (
    <AdminFieldset legend={group.label}>
      <GridOptions
        name={name}
        options={[...checked, ...unchecked.slice(0, fill)]}
      />
      {remaining.length > 0 && (
        <details class="linked-items-more">
          <summary>{moreLabel(group.label)}</summary>
          <GridOptions name={name} options={remaining} />
        </details>
      )}
    </AdminFieldset>
  );
};

export const LinkedItemsGrid = ({
  groups,
  labels,
  name,
}: {
  groups: readonly LinkedItemGroup[];
  labels: LinkedItemsGridLabels;
  name: string;
}): JSX.Element => (
  <div class="linked-items-editor">
    <div class="linked-items-heading">
      <h2>{labels.heading}</h2>
      <p>{labels.note(countLinked(groups))}</p>
    </div>
    <div class="linked-items-grid">
      {groups.map((group) => (
        <GridGroup group={group} moreLabel={labels.more} name={name} />
      ))}
    </div>
  </div>
);

const singleKindCheckboxes =
  (termKey: string, name: string) =>
  ({
    labels,
    options,
  }: {
    labels: LinkedItemsGridLabels;
    options: readonly LinkedItemOption[];
  }): JSX.Element => (
    <LinkedItemsGrid
      groups={[{ label: t(termKey), options }]}
      labels={labels}
      name={name}
    />
  );

/** The listing checkbox grid that a page saves as its whole member set. */
export const ListingCheckboxes = singleKindCheckboxes(
  "terms.listings",
  "listingIds",
);

/** The group checkbox grid that a page saves as its whole member set. */
export const GroupCheckboxes = singleKindCheckboxes("terms.groups", "groupIds");

export const LinkedItemsCheckboxes = ({
  groups,
  name,
  heading = defaultHeading,
  leading,
}: {
  groups: readonly LinkedItemGroup[];
  /** The checkbox input name shared by every option. */
  name: string;
  /** Override the default "Linked …" heading wording. */
  heading?: LinkedItemsHeading | undefined;
  /** Rendered inside a single-type list, before its checkboxes (for example a
   * "select all" toggle). */
  leading?: Child | undefined;
}): JSX.Element => {
  const withOptions = groups.filter((group) => group.options.length > 0);
  const checkboxes = (options: readonly LinkedItemOption[]) =>
    selectedFirst(activeFirst(options)).map((option) =>
      optionCheckbox(name, option),
    );
  const count = countLinked(withOptions);
  const only = withOptions.length === 1 ? withOptions[0] : undefined;
  if (only) {
    return (
      <fieldset class="checkboxes">
        <legend>{heading({ count, type: only.label.toLowerCase() })}</legend>
        {leading}
        {checkboxes(only.options)}
      </fieldset>
    );
  }
  return (
    <>
      <p>
        <strong>{heading({ count, type: null })}</strong>
      </p>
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
