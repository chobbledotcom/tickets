/**
 * Shared read-only view of the `transfers` ledger. Three admin surfaces use it:
 * the transfer list, a single account's running-balance statement, and the
 * per-attendee statement panel on the edit-attendee page.
 *
 * Render-only: the feature layer builds the {@link LedgerNames} lookup, and
 * decrypts attendee names with the session key, so this module never touches
 * the database. An id absent from that lookup is a deleted entity that still
 * keeps its ledger rows, so it renders as plain text with no link. A linked
 * account points at the record it belongs to: the attendee or service event,
 * the listing, or the modifier.
 */

import {
  isRowAccountType,
  isSingletonAccountType,
  type RowAccountType,
  type SingletonAccountType,
} from "#accounting/accounts.ts";
import {
  isManualLedgerTransfer,
  manualLedgerEntryOptionsFor,
} from "#accounting/manual-entries.ts";
import { isServicing } from "#db/attendees/kind.ts";
import { t } from "#i18n";
import {
  type AdminDestinationId,
  adminDestinationAllowed,
  adminPath,
  adminRecordPath,
} from "#shared/admin-surface/index.ts";
import {
  type AttendeeLinkRefs,
  attendeeDestination,
} from "#shared/attendees/links.ts";
import {
  formatCurrency,
  formatSignedCurrency,
} from "#shared/currency/index.ts";
import { formatDatetimeShort } from "#shared/dates/index.ts";
import { ledgerEntryEditHref } from "#shared/ledger/links.ts";
import type { AccountRef, Transfer } from "#shared/ledger/types.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import {
  renderAdminPageSpec,
  type SurfaceBody,
} from "#templates/admin/admin-page-spec.tsx";
import type { DetailRow } from "#templates/admin/detail-rows.tsx";
import { DetailTable } from "#templates/components/detail-table.tsx";
import { PageBlock } from "#templates/components/page-structure.tsx";
import type { SurfaceViewer } from "#templates/components/surface-link.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { TableActionRow } from "#templates/components/table-action-row.tsx";
import type { ColumnKind } from "#templates/components/table-columns.ts";
import type { AdminSession } from "#types";
import {
  LedgerDateRange,
  type LedgerFilterData,
  LedgerViewToggle,
  ScopeFilter,
} from "./filter.tsx";
import {
  humanAmount,
  humanDescription,
  transferEventLabel,
} from "./formatting.tsx";

/**
 * Display names for the row-backed account legs the ledger renders. Each entry
 * is a bounded id→name lookup that the feature layer builds. It decrypts
 * attendee names with the session key, and it reads listing and modifier names
 * from their loaders. An id missing from a lookup is a deleted entity whose
 * ledger rows survive, so its leg renders as plain text with no link.
 */
export interface LedgerNames {
  attendees: AttendeeLinkRefs;
  listings: Map<number, string>;
  modifiers: Map<number, string>;
}

/** Resolved presentation of one account leg: the display text and an optional
 * destination to the owning record. Singletons and deleted entities have no link. */
type AccountLabel = { text: string; destination?: AdminDestinationId };

type RowAccountKind = {
  name: (id: number, refs: LedgerNames) => string | undefined;
  destination: (id: number, refs: LedgerNames) => AdminDestinationId;
  fallbackKey: string;
};

/** Both `cost` and `revenue` legs are backed by a listing, so they read the
 * same names, link to the same listing page, and share one fallback key. */
const listingBackedKind: RowAccountKind = {
  destination: () => "listing",
  fallbackKey: "admin.ledger.fallback.revenue",
  name: (id, refs) => refs.listings.get(id),
};

/** Row-backed account resolvers keyed by ledger account type. Exhaustive over
 * {@link RowAccountType}, so a new type must define its label source and link
 * target here. Every target is the record's own admin page, never the ledger
 * again. Each target comes from the one route declaration, not a path written
 * here. */
const ROW_ACCOUNT_KINDS: Record<RowAccountType, RowAccountKind> = {
  attendee: {
    // A service event is an attendee row of its own kind, so the kind picks
    // between the attendee page and the service event page.
    destination: (id, refs) =>
      attendeeDestination(refs.attendees.kinds.get(id)),
    fallbackKey: "admin.ledger.fallback.attendee",
    name: (id, refs) => refs.attendees.names.get(id),
  },
  business_cost: {
    destination: () => "servicingEdit",
    fallbackKey: "admin.ledger.fallback.business_cost",
    name: (id, refs) =>
      isServicing(refs.attendees.kinds.get(id))
        ? refs.attendees.names.get(id)
        : undefined,
  },
  cost: listingBackedKind,
  modifier: {
    destination: () => "modifier",
    fallbackKey: "admin.ledger.fallback.modifier",
    name: (id, refs) => refs.modifiers.get(id),
  },
  revenue: listingBackedKind,
};

/** A deleted record can still have a ledger account. */
export const ledgerNameOrNull = (
  type: RowAccountType,
  id: number,
  names: LedgerNames,
): string | null => ROW_ACCOUNT_KINDS[type].name(id, names) ?? null;

/** Singleton accounts get a friendly, link-free name from i18n, matched on the
 * account type alone (`writeoff:*` is one logical account regardless of id).
 * Exhaustive over {@link SingletonAccountType}. */
const SINGLETON_LABEL_KEYS: Record<SingletonAccountType, string> = {
  external: "admin.ledger.account.external",
  fee_income: "admin.ledger.account.fee_income",
  tax: "admin.ledger.account.tax",
  writeoff: "admin.ledger.account.writeoff",
};

/**
 * Resolve an account reference to its display text and optional ledger link.
 * Singletons (`external:world`, `fee_income:booking`, `writeoff:*`) get a
 * friendly i18n name and never link. Row-backed accounts link to their entity
 * by name. When the id is absent from `names` (a deleted entity that kept its
 * ledger rows), the leg falls back to plain "<Entity> #<id>" with no link.
 */
const resolveAccountLabel = (
  account: AccountRef,
  names: LedgerNames,
): AccountLabel => {
  if (isSingletonAccountType(account.type)) {
    return { text: t(SINGLETON_LABEL_KEYS[account.type]) };
  }
  if (!isRowAccountType(account.type)) {
    throw new Error(`Unknown money account type: ${account.type}`);
  }
  const kind = ROW_ACCOUNT_KINDS[account.type];
  const id = Number(account.id);
  const name = ledgerNameOrNull(account.type, id, names);
  return name === null
    ? { text: t(kind.fallbackKey, { id }) }
    : { destination: kind.destination(id, names), text: name };
};

/** The plain display text for an account (no link), for headings/captions. */
export const accountLabelText = (
  account: AccountRef,
  names: LedgerNames,
): string => resolveAccountLabel(account, names).text;

/** One resolved account leg as cell content: a link when the entity exists,
 * plain (escaped) text otherwise. Interpolated (`{accountCell(...)}`) rather than
 * a `<Component/>` so the plain-text case can stay un-wrapped, like the activity
 * log's bare link cells. */
export const accountCellFor =
  (names: LedgerNames, surface: SurfaceViewer) =>
  (account: AccountRef): JSX.Element | string => {
    const { text, destination } = resolveAccountLabel(account, names);
    if (
      destination === undefined ||
      !adminDestinationAllowed(destination, surface.adminLevel, surface.mode)
    ) {
      return text;
    }
    return <a href={adminRecordPath(destination, account.id)}>{text}</a>;
  };

export const canAddLedgerEntry = (
  account: AccountRef,
  names: LedgerNames,
  surface: SurfaceViewer,
): boolean =>
  adminDestinationAllowed(
    "ledgerAdd",
    surface.adminLevel,
    surface.mode,
    "POST",
  ) &&
  manualLedgerEntryOptionsFor(account).length > 0 &&
  resolveAccountLabel(account, names).destination !== undefined;

export const ledgerEditReturnUrl = (
  surface: SurfaceViewer,
  returnUrl: string,
): string | undefined =>
  adminDestinationAllowed(
    "ledgerEdit",
    surface.adminLevel,
    surface.mode,
    "POST",
  )
    ? returnUrl
    : undefined;

export const amountCell = (
  transfer: Transfer,
  label: string,
  returnUrl?: string,
): JSX.Element | string =>
  !returnUrl || !isManualLedgerTransfer(transfer) ? (
    label
  ) : (
    <a href={ledgerEntryEditHref(transfer.id, returnUrl)}>{label}</a>
  );

/** One column of a ledger-style table: its header key, how a row renders into
 *  its cell, and an optional alignment class applied to both. */
export type LedgerColumn<Row> = {
  headerKey: string;
  cell: (row: Row) => JSX.Element | string;
  class?: ColumnKind;
};

/** The right-aligned money column shape shared by every ledger table. */
export const amountColumn = <Row,>(
  headerKey: string,
  cell: (row: Row) => JSX.Element | string,
): LedgerColumn<Row> => ({ cell, class: "amount", headerKey });

export const LedgerColumnsTable = <Row,>({
  columns,
  rows,
}: {
  columns: LedgerColumn<Row>[];
  rows: Row[];
}): JSX.Element =>
  renderTable(
    defineTable(
      columns.map((column) => {
        const base: Omit<TableColumn<Row>, "class"> = {
          cell: (row) => column.cell(row),
          header: t(column.headerKey),
        };
        return column.class === undefined
          ? base
          : { ...base, class: column.class };
      }),
    ),
    rows,
    { empty: t("admin.ledger.empty") },
  );

/** The shared leading column: a transfer's business time. */
export const timeColumn = <Row,>(
  occurredAt: (row: Row) => string,
): LedgerColumn<Row> => ({
  cell: (row) => formatDatetimeShort(occurredAt(row)),
  headerKey: "admin.ledger.col.time",
});

/**
 * The historical transfer list: every leg as From → To with its kind, time, and
 * amount. Scrollable on narrow screens like the other admin tables.
 */
type TransferTableData = {
  transfers: Transfer[];
  names: LedgerNames;
  returnUrl?: string | undefined;
  surface: SurfaceViewer;
};

type TransferColumns = (
  accountCell: (account: AccountRef) => JSX.Element | string,
  returnUrl: string | undefined,
) => LedgerColumn<Transfer>[];

const makeTransferTable =
  (columns: TransferColumns) =>
  ({ transfers, names, returnUrl, surface }: TransferTableData): JSX.Element =>
    LedgerColumnsTable({
      columns: columns(accountCellFor(names, surface), returnUrl),
      rows: transfers,
    });

const transferColumns = (
  activity: LedgerColumn<Transfer>[],
  amountLabel: (transfer: Transfer) => string,
  returnUrl: string | undefined,
): LedgerColumn<Transfer>[] => [
  timeColumn((transfer: Transfer) => transfer.occurredAt),
  ...activity,
  amountColumn<Transfer>("admin.ledger.col.amount", (transfer) =>
    amountCell(transfer, amountLabel(transfer), returnUrl),
  ),
];

const LedgerTable = makeTransferTable((accountCell, returnUrl) =>
  transferColumns(
    [
      {
        cell: transferEventLabel,
        headerKey: "admin.ledger.col.event",
      },
      {
        cell: (transfer) => (
          <>
            {accountCell(transfer.source)} &rarr;{" "}
            {accountCell(transfer.destination)}
          </>
        ),
        headerKey: "admin.ledger.col.from_to",
      },
    ],
    (transfer) => formatCurrency(transfer.amount),
    returnUrl,
  ),
);

const HumanLedgerTable = makeTransferTable((accountCell, returnUrl) =>
  transferColumns(
    [
      {
        cell: (transfer) => humanDescription(transfer, accountCell),
        headerKey: "admin.ledger.col.activity",
      },
    ],
    (transfer) => formatSignedCurrency(humanAmount(transfer)),
    returnUrl,
  ),
);

export type LedgerPageData = LedgerFilterData & {
  transfers: Transfer[];
  names: LedgerNames;
  truncated: boolean;
  stats: DetailRow[];
  /** Scope heading above the stats table — the listing name when scoped to one,
   *  null for the whole-business view (which needs no heading). */
  statsHeading: string | null;
  returnUrl: string;
};

const LedgerStats = ({ data }: { data: LedgerPageData }): JSX.Element => (
  <>
    {data.statsHeading && <h2>{data.statsHeading}</h2>}
    <DetailTable rows={data.stats} />
  </>
);

/** Render a page under the Ledger nav section, supplying the per-render surface. */
export const ledgerPage = (
  session: AdminSession,
  title: string,
  body: SurfaceBody,
  opts: { error?: string | undefined; guide?: true } = {},
): string =>
  renderAdminPageSpec({
    body,
    flash: { error: opts.error },
    guide: opts.guide,
    route: "ledger",
    session,
    title,
  });

/**
 * The operator ledger page: range-scoped stats, dates, listing/group scope, then
 * the visible transfer list (newest first, cash legs
 * hidden). `truncated` surfaces a "showing recent" note when older transfers
 * were dropped, like the global log.
 */
export const adminLedgerPage = (
  data: LedgerPageData,
  session: AdminSession,
): string =>
  ledgerPage(
    session,
    t("admin.ledger.heading"),
    (surface) => (
      <>
        <LedgerStats data={data} />
        <PageBlock>
          <LedgerDateRange data={data} />
          <ScopeFilter data={data} />
          {adminDestinationAllowed(
            "servicingNew",
            surface.adminLevel,
            surface.mode,
            "POST",
          ) && (
            <TableActionRow>
              <a href={adminPath("servicingNew", {})}>
                {t("admin.ledger.record_business_cost")}
              </a>
            </TableActionRow>
          )}
          <LedgerViewToggle data={data} />
          {(data.filters.view === "dual" ? LedgerTable : HumanLedgerTable)({
            names: data.names,
            returnUrl: ledgerEditReturnUrl(surface, data.returnUrl),
            surface,
            transfers: data.transfers,
          })}
          {data.truncated && <p>{t("admin.ledger.recent")}</p>}
        </PageBlock>
      </>
    ),
    { guide: true },
  );
