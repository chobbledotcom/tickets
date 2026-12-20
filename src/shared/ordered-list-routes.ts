/**
 * The two move routes of one ordered list, built from its declaration. Each
 * route moves its row to just before or just after the row the `anchor`
 * field names. The arrows name the next row up or down, and a drop names the
 * row it lands next to. A row or a parent that is gone answers 404. An
 * anchor that is gone, or is the row itself, changes nothing. A `returnUrl`
 * field brings the operator back to the filtered page.
 */

import type { OrderedCollection } from "#db/ordered-collection.ts";
import { requiredMapValue } from "#fp";
import { t } from "#i18n";
import { formPolicyFor } from "#routes/auth.ts";
import { notFoundResponse, redirect } from "#routes/response.ts";
import { adminDestinationAt } from "#shared/admin-surface.ts";
import { authedHandlerWithStep } from "#shared/app-forms.ts";
import { attributeIdFromKey } from "#shared/attribute-filter.ts";
import { isListingFilter } from "#shared/listing-filter.ts";
import type {
  IdRow,
  OrderedListSpec,
  ParentOf,
  RowParams,
} from "#shared/ordered-list.ts";
import { hrefWithParams } from "#shared/path.ts";
import {
  type ChangeOrder,
  type MoveOutcome,
  type MovePlace,
  moveKey,
} from "#shared/reorder.ts";
import type { ParamsRoute } from "#shared/response-steps.ts";
import { parsePositiveInt } from "#shared/validation/number.ts";

/** The order of a list whose rows go by their id. A list under a parent
 *  record stores its rows under that parent. */
type OrderOf<RowPath extends string> =
  ParentOf<RowPath> extends number
    ? OrderedCollection<"id", string>
    : OrderedCollection<"id", undefined>;

/** Store the rows of one parent in this new order. */
type Arrange<RowPath extends string, Row> = (
  rows: readonly Row[],
  parent: ParentOf<RowPath>,
) => Promise<void>;

/** How one list stores its order: in the ordered collection of its ids, or
 *  by its own step. */
type Storage<RowPath extends string, Row> = Row extends IdRow
  ?
      | { readonly order: OrderOf<RowPath> }
      | { readonly arrange: Arrange<RowPath, Row> }
  : { readonly arrange: Arrange<RowPath, Row> };

/** How one list reads and stores its order. */
export type OrderedListStore<RowPath extends string, Row, Key = unknown> = {
  /** The rows under one parent, in their stored order. Null when the parent
   *  is gone. */
  readonly rows: (
    parent: ParentOf<RowPath>,
    target: Key,
  ) => readonly Row[] | null | Promise<readonly Row[] | null>;
} & Storage<RowPath, Row>;

/** The two move routes, keyed as the route table keys them. */
export type OrderedListRoutes<RowPath extends string> = Record<
  `POST ${RowPath}/move-${MovePlace}`,
  ParamsRoute<RowParams<RowPath>>
>;

/** The step that stores a new order. A collection of ids stores the ids,
 *  under the parent when the list has one. */
const arrangeStep = <RowPath extends string, Row>(
  storage: Storage<RowPath, Row>,
): Arrange<RowPath, Row> => {
  if ("arrange" in storage) return storage.arrange;
  const { order } = storage;
  const idsOf = (rows: readonly Row[]): number[] =>
    (rows as readonly IdRow[]).map((row) => row.id);
  return (rows, parent) =>
    parent === undefined
      ? (order as OrderedCollection<"id", undefined>).arrange({
          keys: idsOf(rows),
        })
      : (order as OrderedCollection<"id", string>).arrange({
          keys: idsOf(rows),
          scope: parent,
        });
};

/** The parts of a list's declaration that its move routes read. */
type MovedList<RowPath extends string, Row, Key> = Pick<
  OrderedListSpec<string, RowPath, Row, Key>,
  "keyOf" | "listPathFor" | "moved" | "paramsOf" | "parentOf" | "rowPath"
>;

type WithOrder<RowPath extends string, Key> = (
  target: Key,
  change: ChangeOrder<Key>,
  parent: ParentOf<RowPath>,
) => Promise<MoveOutcome>;

type MoveStore<RowPath extends string, Row, Key> =
  | OrderedListStore<RowPath, Row, Key>
  | { withOrder: WithOrder<RowPath, Key> };

/** Move rows for stores that expose separate read and arrange operations. */
const moveStoredRows = <RowPath extends string, Row, Key>(
  spec: Pick<MovedList<RowPath, Row, Key>, "keyOf" | "paramsOf">,
  store: OrderedListStore<RowPath, Row, Key>,
): WithOrder<RowPath, Key> => {
  const arrange = arrangeStep<RowPath, Row>(store);
  return async (target, change, parent) => {
    const rows = (await store.rows(parent, target)) ?? [];
    const rowByKey = new Map(
      rows.map((row) => [spec.keyOf(spec.paramsOf(row, parent)), row]),
    );
    return change([...rowByKey.keys()], (keys) =>
      arrange(
        keys.map((key) => requiredMapValue(rowByKey, key)),
        parent,
      ),
    );
  };
};

const changeOrder =
  <Key>(target: Key, place: MovePlace, anchorText: string): ChangeOrder<Key> =>
  async (keys, arrange) => {
    const anchor = keys.find((key) => String(key) === anchorText);
    const order =
      anchor === undefined ? null : moveKey(keys, target, place, anchor);
    if (order === null) return keys.includes(target) ? "stale" : "missing";
    await arrange(order);
    return "moved";
  };

/** The form can keep list filters, but cannot choose the page to show. */
const listReturnUrl = (path: string, submitted: string): string => {
  if (!submitted.startsWith(`${path}?`)) return path;
  const { searchParams } = new URL(submitted, "http://localhost");
  const filters = searchParams.entries().filter(([name, value]) => {
    if (name === "iframe") return value === "true";
    if (path !== "/admin/listings") return false;
    if (name === "type") return isListingFilter(value);
    return (
      (name === "group" || attributeIdFromKey(name) !== null) &&
      parsePositiveInt(value) !== null
    );
  });
  const params = new URLSearchParams(Array.from(filters));
  return hrefWithParams(path, params);
};

export const orderedListRoutes = <RowPath extends string, Row, Key>(
  spec: MovedList<RowPath, Row, Key>,
  store: MoveStore<RowPath, Row, Key>,
): OrderedListRoutes<RowPath> => {
  const auth = formPolicyFor(adminDestinationAt(`${spec.rowPath}/move-before`));
  const withOrder =
    "withOrder" in store ? store.withOrder : moveStoredRows(spec, store);
  const move = (place: MovePlace): ParamsRoute<RowParams<RowPath>> =>
    authedHandlerWithStep<RowParams<RowPath>, undefined>(
      { auth },
      async ({ form, params }) => {
        const parent = spec.parentOf(params);
        const target = spec.keyOf(params);
        const outcome = await withOrder(
          target,
          changeOrder(target, place, form.getString("anchor")),
          parent,
        );
        if (outcome === "missing") return notFoundResponse();
        const listPath = listReturnUrl(
          spec.listPathFor(params),
          form.getString("returnUrl"),
        );
        if (outcome === "stale") {
          return redirect(listPath, t("common.reorder_stale"), false, {
            status: 409,
          });
        }
        return redirect(listPath, t(spec.moved), true);
      },
    );
  return {
    [`POST ${spec.rowPath}/move-after`]: move("after"),
    [`POST ${spec.rowPath}/move-before`]: move("before"),
  } as OrderedListRoutes<RowPath>;
};

/** The rows of a list read as bare ids. */
export const idRows = (ids: readonly number[]): IdRow[] =>
  ids.map((id) => ({ id }));
