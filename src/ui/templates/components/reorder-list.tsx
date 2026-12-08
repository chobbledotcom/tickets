// effects: pure
/**
 * Generic reorderable-list UI primitives shared by the admin collection pages
 * (questions, attributes): an empty-or-table helper, a reorderable detail-page
 * count table, and a full reorderable collection page shell.
 */

import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { isReadOnly } from "#shared/read-only-mode.ts";
import type {
  ReorderColumnOptions,
  TableColumn,
} from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { WritableOnly } from "#templates/admin/writable-only.tsx";
import {
  type AdminFormLayout,
  AdminSaveForm,
} from "#templates/components/admin-form.tsx";
import { linkCell } from "#templates/components/link-cell.tsx";
import { renderTable } from "#templates/components/table.tsx";
import type { AdminSession } from "#types";

/** Show the table (or whatever `whenPresent` builds) for a non-empty list, or
 * the supplied note content in a paragraph when the list is empty. */
export const itemsOrEmptyNote = <T,>(
  items: T[],
  emptyContent: Child,
  whenPresent: (items: T[]) => JSX.Element,
): JSX.Element =>
  items.length === 0 ? <p>{emptyContent}</p> : whenPresent(items);

const itemsOrEmptyReorderTable = <T,>(
  items: T[],
  emptyText: string,
  options: ReorderColumnOptions<T>,
  columns: readonly TableColumn<T>[],
): JSX.Element =>
  itemsOrEmptyNote(items, <em>{emptyText}</em>, (rows) =>
    renderTable(defineTable(columns), rows, { reorder: options }),
  );

/** An owner-only add form whose fields are already rendered by a form schema. */
const AddItemForm = ({
  action,
  formHtml,
  id,
  label,
  presentation,
}: {
  action: string;
  formHtml: string;
  id: string;
  label: string;
  presentation: AdminFormLayout;
}): JSX.Element => (
  <WritableOnly>
    <AdminSaveForm
      action={action}
      id={id}
      {...presentation}
      submitIcon="plus"
      submitLabel={label}
    >
      <Raw html={formHtml} />
    </AdminSaveForm>
  </WritableOnly>
);

/** The rows of a reorderable table, the note when there are none, and the
 *  reorder column from the rows' ordered list. */
type ReorderRows<T> = {
  items: T[];
  emptyText: string;
  reorder: ReorderColumnOptions<T>;
};

/** The two columns every parent collection table opens with: a link to the
 *  item's detail page and the quantity of its children. */
export const parentCountColumns = <T extends { id: number }>(opts: {
  childCount: (item: T) => number;
  childHeader: string;
  detailHref: (item: T) => string;
  label: (item: T) => string;
  labelHeader: string;
}): TableColumn<T>[] => [
  {
    cell: linkCell(opts.detailHref, opts.label),
    header: opts.labelHeader,
  },
  {
    cell: opts.childCount,
    class: "quantity",
    header: opts.childHeader,
  },
];

/** A detail-page section for ordered text children: a heading, an owner-only
 *  add form, and a reorderable count table whose rows link to each child's
 *  edit page. Shared by attribute options and question answers. */
export const orderedChildSection = <T extends { id: number; text: string }>(
  opts: ReorderRows<T> & {
    addAction: string;
    addFormHtml: string;
    addFormId: string;
    addLabel: string;
    countHeader: string;
    counts: ReadonlyMap<number, number>;
    heading: string;
    labelHeader: string;
  },
): JSX.Element => (
  <>
    <h2>{opts.heading}</h2>
    <AddItemForm
      action={opts.addAction}
      formHtml={opts.addFormHtml}
      id={opts.addFormId}
      label={opts.addLabel}
      presentation={{ layout: "inline" }}
    />
    {itemsOrEmptyReorderTable(opts.items, opts.emptyText, opts.reorder, [
      {
        cell: (item: T) =>
          isReadOnly() ? (
            item.text
          ) : (
            <a href={`${opts.reorder.path(item)}/edit`}>{item.text}</a>
          ),
        header: opts.labelHeader,
      },
      {
        cell: (item: T) => opts.counts.get(item.id) ?? 0,
        class: "quantity" as const,
        header: opts.countHeader,
      },
    ])}
  </>
);

/** A reorderable admin collection page: the "add new item" form (owner-only),
 *  then either an empty note or the reorderable table of items, then the guide
 *  footer — all inside the standard error-flash admin shell. Shared by the
 *  questions and attributes list pages, which differ only in their labels,
 *  columns, and per-row cells. */
export const reorderableListPage = <T,>(
  opts: ReorderRows<T> & {
    title: string;
    route: AdminDestinationId;
    session: AdminSession;
    error: string | undefined;
    newFormId: string;
    addFormHtml: string;
    addLabel: string;
    addLayout: AdminFormLayout;
    columns: readonly TableColumn<T>[];
  },
): string =>
  renderAdminPageSpec({
    body: (
      <>
        <AddItemForm
          action={adminPattern(opts.route)}
          formHtml={opts.addFormHtml}
          id={opts.newFormId}
          label={opts.addLabel}
          presentation={opts.addLayout}
        />

        {itemsOrEmptyReorderTable(
          opts.items,
          opts.emptyText,
          opts.reorder,
          opts.columns,
        )}
      </>
    ),
    flash: { error: opts.error },
    guide: true,
    route: opts.route,
    session: opts.session,
    title: opts.title,
  });
