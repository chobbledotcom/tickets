// effects: pure
/**
 * The edit-panel and listing-link helpers that the admin page modules share.
 */

import type { Child } from "#jsx/jsx-runtime.ts";
import type {
  AdminPathParams,
  AdminRecordDestinationId,
} from "#shared/admin-surface/ids.ts";
import { adminPath } from "#shared/admin-surface/index.ts";
import { Flash } from "#shared/forms/flash.tsx";
import {
  type AdminFormLayout,
  AdminSaveForm,
} from "#templates/components/admin-form.tsx";
import { linkCell } from "#templates/components/link-cell.tsx";

/** A link to a listing's admin page showing its name. Owned here so the same
 *  admin listing link is not re-authored across the attendee form and the
 *  booking-QR page. */
export const adminListingLink = linkCell(
  (listing: { id: number; name: string }) => `/admin/listing/${listing.id}`,
  (listing) => listing.name,
);

/** The error notice of an edit panel: nothing when there is no error. */
export const errorFlash = (error?: string): JSX.Element | null =>
  error === undefined ? null : <Flash error={error} />;

/** Wrap an entity edit panel with its optional rejected-form error. */
export const editPanel =
  (error?: string) =>
  (children: Child): JSX.Element => (
    <>
      {errorFlash(error)}
      {children}
    </>
  );

/** The Edit tab of a record page: the save form posting to the route that
 * edits that record, with any rejection message above it. Naming the route
 * once keeps the panel and the handler on the same path. */
export const recordEditPanel =
  <Id extends AdminRecordDestinationId>(
    route: Id,
    submitLabel: Child,
    presentation: AdminFormLayout,
  ) =>
  (id: number, error: string | undefined, fields: Child): JSX.Element =>
    editPanel(error)(
      <AdminSaveForm
        action={adminPath(route, { id } as AdminPathParams<Id>)}
        {...presentation}
        submitLabel={submitLabel}
      >
        {fields}
      </AdminSaveForm>,
    );
