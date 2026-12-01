/**
 * The admin-page openers: the families every admin page opens through. Each
 * renders via the AdminPageSpec module's renderer. The edit-panel and
 * listing-link helpers the page modules share also live here.
 */

import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import type {
  AdminDestinationId,
  AdminPathParams,
  AdminRecordDestinationId,
} from "#shared/admin-surface/ids.ts";
import { adminPath } from "#shared/admin-surface.ts";
import type { FlashFields } from "#shared/flash-fields.ts";
import { Flash } from "#shared/forms/flash.tsx";
import {
  type FlashPageRenderer,
  renderAdminPageSpec,
} from "#templates/admin/admin-page-spec.tsx";
import type { GuideSectionId } from "#templates/admin/guide/anchors.ts";
import { linkCell } from "#templates/components/link-cell.tsx";
import { SaveForm } from "#templates/components/save-form.tsx";
import type { AdminSession } from "#types";

/** The guide link of a page: the guide of the area of its route, or a section. */
type Guide = GuideSectionId | true;

/** A link to a listing's admin page showing its name. Owned here so the same
 *  admin listing link is not re-authored across the attendee form and the
 *  booking-QR page. */
export const adminListingLink = linkCell(
  (listing: { id: number; name: string }) => `/admin/listing/${listing.id}`,
  (listing) => listing.name,
);

/** Render an admin page to an HTML string with no flash — the plain wrapper
 *  the confirm pages, the bulk-email page, the Site-tab collection pages, and
 *  the API-keys pages share. */
export const renderAdminPage = (
  route: AdminDestinationId,
  session: AdminSession,
  title: string,
  children: Child,
  guide?: Guide,
): string => openWithNotices(route, title, children, session, {}, guide);

/** The one notice-carrying page render the openers share: the spec's flash
 *  bag carries whatever the route passed back, and an empty bag renders no
 *  notice at all. */
const openWithNotices = (
  route: AdminDestinationId,
  title: string,
  body: Child,
  session: AdminSession,
  flash: FlashFields,
  guide?: Guide,
): string =>
  renderAdminPageSpec({
    body,
    flash,
    guide,
    route,
    session,
    title,
  });

/** CRUD edit-page admin opener: takes the page title (and optional `active`),
 *  returns a function taking (session, error) and producing a page-body
 *  receiver. Renders an error Flash when error is set; otherwise no Flash.
 *  Used by the holiday/logistics edit pages. */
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
  <Id extends AdminRecordDestinationId>(route: Id, submitLabel: Child) =>
  (id: number, error: string | undefined, fields: Child): JSX.Element =>
    editPanel(error)(
      <SaveForm
        action={adminPath(route, { id } as AdminPathParams<Id>)}
        submitLabel={submitLabel}
      >
        {fields}
      </SaveForm>,
    );

/** The detail, edit, and guard pages: one error notice over a bespoke body.
 *  Binds the title, nav link, and any guide section once; the renderer takes
 *  the viewer and the rejection notice, then the body. */
export const errorAdminPage =
  (title: string, route: AdminDestinationId, guide?: Guide) =>
  (session: AdminSession, error: string | undefined) =>
  (body: Child): string =>
    openWithNotices(route, title, body, session, { error }, guide);

/** Bind a dashboard page to its title, nav link, guide section, and a body
 *  built from the loaded data; the renderer carries the notices its route
 *  passes back — the shape the backup and update dashboards share. */
export function flashDataPage<Data>(
  titleKey: string,
  route: AdminDestinationId,
  guide: Guide,
  renderBody: (data: Data) => Child,
): (
  session: AdminSession,
  data: Data,
  error?: string,
  success?: string,
) => string {
  return (session, data, error, success) =>
    openWithNotices(
      route,
      t(titleKey),
      renderBody(data),
      session,
      { error, success },
      guide,
    );
}

/** The pages that carry their error/success notices in one opts bag (the
 *  users list, the site tab). Binds the title, nav highlight, and guide
 *  section once. */
export const flashOptsPage =
  (title: string, route: AdminDestinationId, guide: Guide) =>
  (
    session: AdminSession,
    opts: { error?: string | undefined; success?: string | undefined },
    body: Child,
  ): string =>
    openWithNotices(route, title, body, session, opts, guide);

/** Bind a single-form page to its title, nav highlight, and any guide section
 *  once; the renderer takes the viewer's session plus the error and success
 *  notices its route passes back — the shape the seeds and catalog-import
 *  pages share. */
export const flashFormPage =
  (
    titleKey: string,
    route: AdminDestinationId,
    body: (session: AdminSession) => Child,
    guide?: Guide,
  ): FlashPageRenderer =>
  (session, error, success) =>
    openWithNotices(
      route,
      t(titleKey),
      body(session),
      session,
      { error, success },
      guide,
    );
