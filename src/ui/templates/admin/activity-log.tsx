/**
 * Admin activity log page template
 */

import type { ActivityLogEntry } from "#db/activity-log.ts";
import { t } from "#i18n";
import type { Child, SafeHtml } from "#jsx/jsx-runtime.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import {
  adminDestinationAllowed,
  adminPattern,
} from "#shared/admin-surface.ts";
import {
  type AttendeeLinkRefs,
  attendeeAdminHref,
} from "#shared/attendee-links.ts";
import { formatRecordDate } from "#shared/date-labels.ts";
import { formatDatetimeShort } from "#shared/dates.ts";
import { ErrorCode, errorCodeLabel } from "#shared/logger.ts";
import { adminSurfaceContext } from "#shared/site-features.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { Panel } from "#templates/components/dashboard.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import type { AdminSession } from "#types";

/** The two activity-log pages (per-listing and global) share this shell: the
 *  spec render at /admin/log with the guide footer after the body. */
const activityLogPage =
  (title: string) =>
  (session: AdminSession) =>
  (body: Child): string =>
    renderAdminPageSpec({
      body,
      guide: "activity-log",
      route: "log",
      session,
      title,
    });

/** Label of the Square signature error, used to spot it in log messages */
const SQUARE_SIGNATURE_LABEL = errorCodeLabel[ErrorCode.SQUARE_SIGNATURE];

/**
 * Hint prepended to Square webhook signature failures. These usually mean a
 * mis-pasted Square credential. Link to settings when the viewer can open them.
 */
const SquareSignatureHint = ({
  surface,
}: {
  surface: AdminSurfaceContext;
}): SafeHtml => {
  const label = t("admin.log.square_signature_hint");
  return (
    <>
      {adminDestinationAllowed("settingsPayment", surface) ? (
        <a href={`${adminPattern("settingsPayment")}#settings-square-webhook`}>
          {label}
        </a>
      ) : (
        label
      )}{" "}
    </>
  );
};

/**
 * Display names for the global log's optional Attendee and Listing columns:
 * each lookup turns a record id into the name shown (and linked) for it. The
 * feature layer builds these — decrypting attendee names with the session key
 * and reading listing names from cache — so the template stays render-only.
 */
export interface ActivityLogRefs {
  attendees: AttendeeLinkRefs;
  listings: Map<number, string>;
}

type GlobalLogContext = {
  refs: ActivityLogRefs;
  surface: AdminSurfaceContext;
};

/** Link an id to its detail page, or render nothing when absent. A deleted
 * attendee keeps its log rows, so its id can outlive the record. */
const idLink = (
  id: number | null,
  buildLink: (id: number) => Child | null,
): Child | null => (id === null ? null : buildLink(id));

/** Link an id to its detail page from a looked-up value, rendering nothing when
 *  the id is absent or no value was loaded for it. `lookup` returns whatever the
 *  link text/target needs (a name, or a name+kind pair), and `anchor` turns the
 *  id and that value into the link. */
const namedRefLink = <Value,>(
  id: number | null,
  lookup: (id: number) => Value | undefined,
  anchor: (id: number, value: Value) => Child,
): Child | null =>
  idLink(id, (id) => {
    const value = lookup(id);
    return value === undefined ? null : anchor(id, value);
  });

const refLink = (
  id: number | null,
  names: Map<number, string>,
  base: string,
): Child | null =>
  namedRefLink(
    id,
    (id) => names.get(id),
    (id, name) => <a href={`${base}/${id}`}>{name}</a>,
  );

const attendeeRefLink = (
  id: number | null,
  refs: ActivityLogRefs["attendees"],
  surface: AdminSurfaceContext,
): Child | null =>
  namedRefLink(
    id,
    // A deleted attendee can be missing its name or its kind. Skip the link
    // unless both are present.
    (id) => {
      const name = refs.names.get(id);
      const kind = refs.kinds.get(id);
      return name === undefined || kind === undefined
        ? undefined
        : { kind, name };
    },
    (id, { kind, name }) => {
      const href = attendeeAdminHref({ id, kind }, surface);
      return href ? <a href={href}>{name}</a> : name;
    },
  );

/** The columns every activity table carries. Each reads only its row, so a
 *  table with no references shows them too. */
const rowOnlyColumns = <TContext extends { surface: AdminSurfaceContext }>(
  formatTime = formatDatetimeShort,
): readonly TableColumn<ActivityLogEntry, TContext>[] => [
  translatedTableColumn<ActivityLogEntry, TContext>(
    "admin.log.col.time",
    (entry) => formatTime(entry.created),
  ),
  translatedTableColumn<ActivityLogEntry, TContext>(
    "admin.log.col.activity",
    (entry, { surface }) => (
      <>
        {entry.message.includes(SQUARE_SIGNATURE_LABEL) ? (
          <SquareSignatureHint surface={surface} />
        ) : null}
        {entry.message}
      </>
    ),
  ),
];

/** The global log's table: every column, with the references it links by. */
const activityLogTable = defineTable<ActivityLogEntry, GlobalLogContext>([
  ...rowOnlyColumns<GlobalLogContext>(),
  translatedTableColumn<ActivityLogEntry, GlobalLogContext>(
    "terms.attendee",
    (entry, { refs, surface }) =>
      attendeeRefLink(entry.attendeeId, refs.attendees, surface),
  ),
  translatedTableColumn<ActivityLogEntry, GlobalLogContext>(
    "terms.listing",
    (entry, { refs }) =>
      refLink(entry.listingId, refs.listings, "/admin/listing"),
  ),
]);

type RecordLogContext = { surface: AdminSurfaceContext };

/** The table for one listing or one attendee: no reference columns, because
 *  every row already shares that record. */
const activityLogRowsTable = defineTable<ActivityLogEntry, RecordLogContext>(
  rowOnlyColumns(),
);
const compactRowsTable = defineTable<ActivityLogEntry, RecordLogContext>(
  rowOnlyColumns(formatRecordDate),
);

const recordActivityRows = (
  entries: ActivityLogEntry[],
  surface: AdminSurfaceContext,
  compactDates = false,
) =>
  renderTable(compactDates ? compactRowsTable : activityLogRowsTable, entries, {
    context: { surface },
    empty: t("admin.log.no_activity"),
  });

/**
 * The Time/Activity log table, scrollable on narrow screens. Shared by the
 * listing and global log pages and the per-attendee log section. Passing `refs`
 * (only the global log does) appends linked Attendee and Listing columns. The
 * listing and attendee views omit them because every row already shares one
 * listing or attendee.
 */
export const ActivityLogTable = ({
  entries,
  refs,
  surface,
}: {
  entries: ActivityLogEntry[];
  refs?: ActivityLogRefs;
  surface: AdminSurfaceContext;
}): JSX.Element =>
  refs === undefined
    ? recordActivityRows(entries, surface)
    : renderTable(activityLogTable, entries, {
        context: { refs, surface },
        empty: t("admin.log.no_activity"),
      });

/** Recent-activity card for a record-sheet overview. Keeps the full-log link
 * in the panel header so flush table bodies stay aligned. */
export const RecordActivityPanel = ({
  allHref,
  compactDates,
  entries,
  surface,
}: {
  allHref: string;
  compactDates?: boolean;
  entries: ActivityLogEntry[];
  surface: AdminSurfaceContext;
}): JSX.Element => (
  <Panel
    action={{
      href: entries.length > 0 ? allHref : undefined,
      label: t("entity.view_all_activity"),
    }}
    className="record-sheet-activity"
    flush={entries.length > 0}
    title={t("attendee_detail.recent_activity")}
  >
    {recordActivityRows(entries, surface, compactDates)}
  </Panel>
);

/**
 * Admin global activity log page (all listings)
 */
export const adminGlobalActivityLogPage = (
  entries: ActivityLogEntry[],
  truncated = false,
  session: AdminSession,
  refs: ActivityLogRefs,
): string =>
  activityLogPage(t("admin.log.heading"))(session)(
    <>
      <ActivityLogTable
        entries={entries}
        refs={refs}
        surface={adminSurfaceContext(session.adminLevel)}
      />
      {truncated && <p>{t("admin.log.recent_entries")}</p>}
    </>,
  );
