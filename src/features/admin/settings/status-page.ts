/** The owner-only attendee-status Edit / Actions entity page. */

import type { AttendeeStatus } from "#db/attendee-statuses.ts";
import type { EditEntityPage } from "#features/admin/entity-write-tab.ts";
import { recordEditPage } from "#features/admin/record-edit-page.ts";
import { statusRecord } from "#shared/records/statuses.ts";
import { AttendeeStatusEditPanel } from "#templates/admin/settings/statuses.tsx";

export const attendeeStatusPage: EditEntityPage<AttendeeStatus> =
  recordEditPage(statusRecord, {
    edit: (status, _ctx, rejected) =>
      Promise.resolve(
        AttendeeStatusEditPanel({
          status,
          ...(rejected ? { error: rejected.error, values: rejected.form } : {}),
        }),
      ),
    navRoute: "status",
  });
