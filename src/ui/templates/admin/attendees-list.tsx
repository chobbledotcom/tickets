// effects: pure
/**
 * Admin attendees browser page — a paginated, filterable table of attendee
 * bookings across every listing. Deliberately minimal: the notes summary plus
 * the shared filtered attendee table, which works out the controls to offer
 * from the page's {@link AttendeeListSetup}.
 */

import type { SystemNote } from "#db/notes/types.ts";
import { t } from "#i18n";
import type { WarningsByAttendee } from "#routes/admin/attendee-warnings.ts";
import type {
  AttendeeListSetup,
  AttendeeListState,
  AttendeeSort,
} from "#shared/attendee-list-controls.ts";
import type { AttendeeTableRow } from "#shared/attendee-table-rows.ts";
import { adminSurfaceContext } from "#shared/site-features.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { AttendeeNotesSummary } from "#templates/admin/attendee-notes.tsx";
import { AttendeeWarningsSummary } from "#templates/admin/attendee-warnings.tsx";
import { FilteredAttendeeTable } from "#templates/attendee-table/controls.tsx";
import { PageBlock } from "#templates/components/page-structure.tsx";
import type { AdminSession } from "#types";

export type AttendeesListPageProps = {
  session: AdminSession;
  rows: AttendeeTableRow[];
  /** The page's controls: every listing, the type filter, sort, and paging. */
  setup: AttendeeListSetup<AttendeeSort>;
  /** The visitor's current filter and sort choices. */
  state: AttendeeListState<AttendeeSort>;
  /** Whether a further page of results exists */
  hasNext: boolean;
  allowedDomain: string;
  phonePrefix: string;
  /** Decrypted notes for the listed attendees (empty when none). */
  systemNotes: SystemNote[];
  /** Attendee id → display name, for labelling notes in the summary. */
  names: Map<number, string>;
  warnings: WarningsByAttendee;
};

/** Admin attendees browser page */
export const adminAttendeesListPage = (
  props: AttendeesListPageProps,
): string => {
  const surface = adminSurfaceContext(props.session.adminLevel);
  return renderAdminPageSpec({
    body: (
      <PageBlock>
        <AttendeeWarningsSummary
          names={props.names}
          summary={(count) => t("attendee_warnings.summary_page", { count })}
          warnings={props.warnings}
        />
        <AttendeeNotesSummary
          names={props.names}
          notes={props.systemNotes}
          summary={(count) => t("notes.summary_page", { count })}
          surface={surface}
        />

        <FilteredAttendeeTable
          hasNext={props.hasNext}
          options={{
            allowedDomain: props.allowedDomain,
            emptyMessage: t("attendees_list.no_attendees_yet"),
            phonePrefix: props.phonePrefix,
            presorted: true,
            rows: props.rows,
            showCheckin: false,
            showDate: false,
            showListing: true,
            surface,
          }}
          view={{ setup: props.setup, state: props.state }}
        />
      </PageBlock>
    ),
    guide: true,
    route: "attendees",
    session: props.session,
    title: t("terms.attendees"),
  });
};
