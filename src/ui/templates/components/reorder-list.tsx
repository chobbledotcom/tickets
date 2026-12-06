// effects: pure
/**
 * Generic reorderable-list UI primitives shared by the admin collection pages
 * (questions, attributes): an empty-or-table helper, a reorderable detail-page
 * count table, and a full reorderable collection page shell.
 */

import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import { CsrfForm } from "#shared/forms/csrf-form.tsx";
import { isReadOnly } from "#shared/read-only-mode.ts";
import type {
  ReorderColumnOptions,
  TableColumn,
} from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { WritableOnly } from "#templates/admin/writable-only.tsx";
import { SubmitButton } from "#templates/components/actions.tsx";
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

/** A reorderable detail-page table: a text column then a quantity column, each
 *  row linking through to the item's own edit page, its move controls posting
 *  to the item's move routes, and ending in a count cell. Shows `emptyText` when
 *  there are no items. Shared by the question answers table and the attribute
 *  options table, which differ only in their headers, empty text, edit/move
 *  routes, and count. */
/** The rows of a reorderable table, the note when there are none, and the
 *  reorder column from the rows' ordered list. */
type ReorderRows<T> = {
  items: T[];
  emptyText: string;
  reorder: ReorderColumnOptions<T>;
};

export const reorderCountTable = <T,>(
  opts: ReorderRows<T> & {
    labelHeader: string;
    countHeader: string;
    editHref: (item: T) => string;
    label: (item: T) => Child;
    count: (item: T) => Child;
  },
): JSX.Element =>
  itemsOrEmptyReorderTable(opts.items, opts.emptyText, opts.reorder, [
    {
      cell: (item: T) =>
        isReadOnly() ? (
          opts.label(item)
        ) : (
          <a href={opts.editHref(item)}>{opts.label(item)}</a>
        ),
      header: opts.labelHeader,
      key: "label",
    },
    {
      cell: (item: T) => opts.count(item),
      class: "quantity" as const,
      header: opts.countHeader,
      key: "count",
    },
  ]);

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
    columns: readonly TableColumn<T>[];
  },
): string =>
  renderAdminPageSpec({
    body: (
      <>
        <WritableOnly>
          <CsrfForm action={adminPattern(opts.route)} id={opts.newFormId}>
            <Raw html={opts.addFormHtml} />
            <SubmitButton icon="plus">{opts.addLabel}</SubmitButton>
          </CsrfForm>
        </WritableOnly>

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
