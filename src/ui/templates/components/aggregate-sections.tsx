// effects: pure
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { Field } from "#shared/forms/field.ts";
import { renderFields } from "#shared/forms/rendering.tsx";
import { isReadOnly } from "#shared/read-only-mode.ts";
import type { IconName } from "#templates/components/actions.tsx";
import { AdminFieldset } from "#templates/components/admin-fieldset.tsx";
import { adminSaveFormComponent } from "#templates/components/admin-form.tsx";
import { mappedItems } from "#templates/components/item-list.tsx";
import { PageBlock } from "#templates/components/page-structure.tsx";

type StackBaseProps = {
  children: Child;
  className?: string | undefined;
};

/**
 * One section of a form: a heading (rendered as the fieldset's <legend>) and
 * the fields that belong under it. This is the ONLY shape a form section takes
 * — model a form as a `FormSection[]` and render it with {@link FormSections}.
 */
export type FormSection = {
  legend: string;
  className?: string | undefined;
  children: Child;
};

/** Build a "render the whole list" function from a "render one section"
 *  function: each section is rendered in order and the results are joined
 *  into one fragment. Shared by the form-section and guide-section folds. */
export const sectionsRenderer =
  <Section,>(
    renderSection: (section: Section) => JSX.Element,
  ): ((sections: readonly Section[]) => JSX.Element) =>
  (sections: readonly Section[]): JSX.Element => (
    <>{sections.map(renderSection)}</>
  );

/** Render the visible sections in order. */
export const FormSections = ({
  sections,
}: {
  sections: readonly FormSection[];
}): JSX.Element =>
  sectionsRenderer((section: FormSection) => (
    <AdminFieldset
      className={section.className || undefined}
      legend={section.legend}
    >
      {section.children}
    </AdminFieldset>
  ))(sections);

export const StackDetails = ({
  children,
  className,
  open,
  summary,
}: StackBaseProps & {
  open?: boolean;
  summary: string;
}): JSX.Element => (
  <details class={className} open={open}>
    <summary>{summary}</summary>
    <PageBlock>{children}</PageBlock>
  </details>
);

export const CheckboxFieldset = ({
  children,
  className,
  hint,
  legend,
}: {
  children: Child;
  className: string;
  hint: string;
  legend: string;
}): JSX.Element => (
  <AdminFieldset className={className} legend={legend}>
    <p>
      <small>{hint}</small>
    </p>
    {children}
  </AdminFieldset>
);

export const CheckboxLabel = ({
  checked,
  children,
  className,
  disabled,
  label,
  name,
  value,
}: {
  checked: boolean | undefined;
  children?: Child;
  className?: string | undefined;
  disabled?: boolean;
  label: Child;
  name: string;
  value?: string;
}): JSX.Element => (
  <label class={className}>
    <input
      checked={checked}
      disabled={disabled || undefined}
      name={name}
      type="checkbox"
      value={value}
    />
    {label}
    {children}
  </label>
);

export const IdCheckboxLabel = ({
  checkedIds,
  children,
  id,
  label,
  name,
}: {
  checkedIds: ReadonlySet<number>;
  children?: Child;
  id: number;
  label: Child;
  name: string;
}): JSX.Element => (
  <CheckboxLabel
    checked={checkedIds.has(id) || undefined}
    label={label}
    name={name}
    value={String(id)}
  >
    {children}
  </CheckboxLabel>
);

/** One tick box per {id, name} item, all submitting under the one repeated
 * form field name. Wrappers stay with the caller: this is only the list. */
export const ItemCheckboxList = <T extends { id: number; name: string }>({
  checkedIds,
  items,
  name,
}: {
  checkedIds: ReadonlySet<number>;
  items: readonly T[];
  name: string;
}): JSX.Element =>
  mappedItems(items, (item) => (
    <CheckboxLabel
      checked={checkedIds.has(item.id) || undefined}
      label={` ${item.name}`}
      name={name}
      value={String(item.id)}
    />
  ));

export const CheckboxForm = adminSaveFormComponent<{
  action: string;
  children: Child;
  id?: string;
  legend: string;
  submitIcon?: IconName;
  submitLabel: string;
}>(({ children, legend, submitIcon = "save", submitLabel }) => ({
  children: <div class="checkboxes">{children}</div>,
  legend,
  submitIcon,
  submitLabel,
}));

export type RunningTotalsConfig = {
  fields: Field[];
  legend: string;
  note: string;
  recalculateHref: string;
  recalculateLabel: string;
  values: Record<string, string | number | null>;
};

export const RunningTotalsFieldset = ({
  children,
  config,
}: {
  children?: Child;
  config: RunningTotalsConfig;
}): JSX.Element => (
  <AdminFieldset legend={config.legend}>
    {children}
    <p>
      <small>{config.note}</small>
    </p>
    <Raw html={renderFields(config.fields, config.values)} />
    <p>
      {/* The recalculate route is a write, blocked in read-only mode, so show
          its label as plain text there rather than a link that can't work. */}
      {isReadOnly() ? (
        config.recalculateLabel
      ) : (
        <a href={config.recalculateHref}>{config.recalculateLabel}</a>
      )}
    </p>
  </AdminFieldset>
);
