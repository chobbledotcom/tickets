// effects: pure
/**
 * The admin page spec and its renderer: the one typed schema every admin page
 * fills in, rendered through the AdminPage shell defined here. Every admin
 * page opens through `renderAdminPageSpec`.
 */

import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import {
  guideOf,
  type NavActive,
  navActiveOf,
} from "#shared/admin-surface/faces.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import type { FlashFields } from "#shared/flash-fields.ts";
import { flashNotice } from "#shared/forms/flash.tsx";
import { addEmbedFrameOrigin } from "#shared/request-context.ts";
import { adminSurfaceContext } from "#shared/site-features.ts";
import type {
  ReorderColumnOptions,
  TableColumn,
} from "#shared/tables/column.ts";
import { AgentHeader } from "#templates/admin/agent-header.tsx";
import { BookingPickerTemplate } from "#templates/admin/booking-picker.tsx";
import type { GuideSectionId } from "#templates/admin/guide/anchors.ts";
import { guideFooter } from "#templates/admin/guide-footer.tsx";
import { ImagePickerTemplate } from "#templates/admin/image-picker.tsx";
import { MarkdownPreviewTemplate } from "#templates/admin/markdown-preview.tsx";
import { MediaEmbedPickerTemplate } from "#templates/admin/media-embed-picker.tsx";
import { AdminModalTemplate } from "#templates/admin/modal.tsx";
import { AdminNav, StaffAdminNav } from "#templates/admin/nav.tsx";
import { AdminPostForm } from "#templates/components/admin-form.tsx";
import { HeadedContent } from "#templates/components/prose-heading.tsx";
import {
  renderListPartTable,
  type TableContextOptions,
} from "#templates/components/table.tsx";
import { Layout } from "#templates/layout.tsx";
import type { AdminSession, Theme } from "#types";

export type AdminPageProps = {
  title: string;
  session: AdminSession;
  surface?: AdminSurfaceContext | undefined;
  active: NavActive;
  bodyClass?: string;
  /** Page identity/custom-CSS hook. Defaults to admin-page. */
  contentClassName?: string;
  /** Optional page theme forwarded to <Layout> — the settings/debug pages
   *  preview the site's saved theme (`s.theme`) rather than the viewer's. */
  theme?: Theme;
  /** Optional flash notice (or any markup) rendered right after <AdminNav>.
   *  Pass a `<Flash .../>` element — or use `flashProps(error, success)` to
   *  build its props. */
  flash?: Child;
  /** Optional head markup, for a page that reloads itself or carries a meta
   *  tag of its own. */
  headExtra?: string | undefined;
  /** Optional page action row, rendered as `<p class="actions">…</p>` right
   *  after the flash (before the body). Pass the action *contents* (for
   *  example an `<ActionButton>` and a `<GuideLink>`). AdminPage wraps them so
   *  the action-row scaffold does not drift per page. Omit when a page has no
   *  actions. */
  actions?: Child;
  children: Child;
};

/** Render an admin page wrapped in <Layout> + <AdminNav>. */
export const AdminPage = ({
  title,
  session,
  surface,
  active,
  bodyClass,
  contentClassName = "admin-page",
  theme,
  flash,
  headExtra,
  actions,
  children,
}: AdminPageProps): JSX.Element => {
  // Admin pages host the Markdown Preview modal, which can preview any HTTPS
  // media embed before the page is saved.
  addEmbedFrameOrigin("https:");
  const resolvedSurface = surface ?? adminSurfaceContext(session.adminLevel);
  return (
    <Layout
      beforeContent={
        <AdminNav active={active} session={session} surface={resolvedSurface} />
      }
      {...(bodyClass !== undefined ? { bodyClass } : {})}
      contentClassName={contentClassName}
      family="admin"
      headExtra={headExtra}
      imageStorageOff={!resolvedSurface.features.storage}
      {...(theme !== undefined ? { theme } : {})}
      title={title}
    >
      {flash}
      {actions !== undefined && <p class="actions">{actions}</p>}
      {children}
      {/* The markdown editor hides its image control on a page without the
          picker, so a page without storage offers no picker. */}
      {resolvedSurface.features.storage && <ImagePickerTemplate />}
      <BookingPickerTemplate />
      <MediaEmbedPickerTemplate />
      <AdminModalTemplate />
      <MarkdownPreviewTemplate />
    </Layout>
  );
};

/** Build the props for an optional error/success Flash notice. The dashboards
 *  and landing pages share the
 *    <Flash {...(error !== undefined ? { error } : {})}
 *           {...(success !== undefined ? { success } : {})} />
 *  pattern. This helper centralises it and keeps exactOptionalPropertyTypes
 *  satisfied at the call sites. */
export const flashProps = (
  error?: string,
  success?: string,
  info?: string,
): { error?: string; success?: string; info?: string } => ({
  ...(error !== undefined ? { error } : {}),
  ...(success !== undefined ? { success } : {}),
  ...(info !== undefined ? { info } : {}),
});

/** The `<h1>` heading plus error/success Flash notice that opens most admin
 *  forms. Shared so the heading-then-flash pair is authored once. */
export const FormHeader = ({
  title,
  ...flash
}: { title: string } & FlashFields): JSX.Element => (
  <HeadedContent heading={title}>{flashNotice(flash)}</HeadedContent>
);

/** The fields every list part carries, whichever shape renders the list. */
type AdminPageListFields<TItem, TContext> = TableContextOptions<TContext> & {
  intro?: Child;
  items: TItem[];
  empty: Child;
  /** Replaces the list-or-empty section when set: the listing's source is
   *  unavailable (the images page: file storage not configured). */
  unavailable?: Child;
  /** Optional move controls, hidden with their column in read-only mode. */
  reorder?: ReorderColumnOptions<TItem> | undefined;
};

/** The standard list body: intro, then the list or its empty note. The list
 *  is the table its columns describe, or the page's own `render` over the
 *  items — never both. */
export type AdminPageListPart<TItem, TContext = undefined> =
  | (AdminPageListFields<TItem, TContext> & {
      columns:
        | readonly TableColumn<TItem, TContext>[]
        | ((
            surface: AdminSurfaceContext,
          ) => readonly TableColumn<TItem, TContext>[]);
      render?: undefined;
    })
  | (AdminPageListFields<TItem, TContext> & {
      render: (items: TItem[], surface: AdminSurfaceContext) => Child;
      columns?: undefined;
    });

/** A body that is one CSRF form, headed by the h1-then-flash pair. */
export type AdminPageFormPart = {
  action: string;
  flash?: FlashFields;
  fields: Child;
};

/** Page body markup, or a builder that reads the page's resolved surface. */
export type SurfaceBody = Child | ((surface: AdminSurfaceContext) => Child);

/** Resolve a static child or a per-render surface callback. */
export const resolveSurfaceBody = (
  body: SurfaceBody,
  surface: AdminSurfaceContext,
): Child => (typeof body === "function" ? body(surface) : body);

/** What it takes to open an admin page: the shell fields every page sets,
 *  plus at most one of `list`, `form`, or `body`. Staff pages (the run
 *  sheet, the logout page) set `staff` instead. Staff pages render through
 *  the staff nav with the bare agent header shown to agent users, and their
 *  notices stay inside the body. */
export type AdminPageSpec<TItem = never, TContext = undefined> = {
  title: string;
  /** The route that the nav marks for the page. The route's area gives the
   *  section and the guide. A page that shows another route in the nav, such
   *  as the list of its record, names that route. */
  route: AdminDestinationId;
  session: AdminSession;
  /** Pre-built surface context when the caller already constructed one. */
  surface?: AdminSurfaceContext | undefined;
  /** Preview the site's saved theme (settings/debug) rather than the
   *  viewer's. */
  theme?: Theme;
  /** Page identity/custom-CSS hook. Defaults to admin-page. */
  contentClassName?: string | undefined;
  bodyClass?: string | undefined;
  /** The notice right after the nav, when the page carries one. */
  flash?: FlashFields;
  /** Head markup of the page's own, such as a meta refresh. */
  headExtra?: string;
  /** Top action row contents. AdminPage renders the scaffold around them. */
  actions?: Child;
  /** The guide link under the body: `true` for the guide section of the
   *  route's area, or the section to open when it differs. */
  guide?: GuideSectionId | true | undefined;
  list?: AdminPageListPart<TItem, TContext>;
  form?: AdminPageFormPart;
  body?: SurfaceBody;
  staff?: { heading?: Child };
};

/** The standard list body: intro, then list-or-empty. */
const listBody = <TItem, TContext>(
  list: AdminPageListPart<TItem, TContext>,
  surface: AdminSurfaceContext,
): JSX.Element => {
  const section =
    list.unavailable !== undefined
      ? list.unavailable
      : list.items.length === 0
        ? list.empty
        : list.render === undefined
          ? renderListPartTable(
              typeof list.columns === "function"
                ? list.columns(surface)
                : list.columns,
              list.items,
              list.reorder,
              list.context,
            )
          : list.render(list.items, surface);
  return (
    <>
      {list.intro}
      {section}
    </>
  );
};

/** The guide link under a page body, when the page names a section. */
const pageGuideFooter = (
  guide: GuideSectionId | true | undefined,
  route: AdminDestinationId,
  surface: AdminSurfaceContext,
): JSX.Element | null => {
  if (guide === undefined) return null;
  return guideFooter(guide === true ? guideOf(route) : guide, surface);
};

/** The render function of a page with notices from its route. It takes the
 *  viewer and the notices, and returns the HTML. */
export type FlashPageRenderer = (
  session: AdminSession,
  error?: string,
  success?: string,
) => string;

/** The render function of a page with loaded data and notices from its route. */
type FlashDataRenderer<Data> = (
  session: AdminSession,
  data: Data,
  error?: string,
  success?: string,
) => string;

/** A page that shows loaded data. A route can pass notices after the data. A
 *  route with none passes the data alone. The viewer and the notices are not
 *  known when the page is defined. */
export const dataPageRenderer =
  <Data,>(
    route: AdminDestinationId,
    titleKey: string,
    renderBody: (
      data: Data,
      session: AdminSession,
      surface: AdminSurfaceContext,
    ) => Child,
    guide?: true,
  ): FlashDataRenderer<Data> =>
  (session, data, error, success) =>
    renderAdminPageSpec({
      body: (surface) => renderBody(data, session, surface),
      flash: { error, success },
      guide,
      route,
      session,
      title: t(titleKey),
    });

const specBody = <TItem, TContext>(
  spec: AdminPageSpec<TItem, TContext>,
  surface: AdminSurfaceContext,
): Child => {
  if (spec.form !== undefined) {
    return (
      <>
        <FormHeader
          error={spec.form.flash?.error}
          info={spec.form.flash?.info}
          success={spec.form.flash?.success}
          title={spec.title}
        />
        <AdminPostForm action={spec.form.action} legend={spec.title}>
          {spec.form.fields}
        </AdminPostForm>
      </>
    );
  }
  if (spec.list !== undefined) return listBody(spec.list, surface);
  return resolveSurfaceBody(spec.body, surface);
};

/** Open an admin page from its spec — the one render function every admin
 *  page goes through. */
export const renderAdminPageSpec = <TItem, TContext = undefined>(
  spec: AdminPageSpec<TItem, TContext>,
): string => {
  const surface = spec.surface ?? adminSurfaceContext(spec.session.adminLevel);
  if (spec.staff !== undefined) {
    return String(
      <Layout
        beforeContent={
          <StaffAdminNav
            active={navActiveOf(spec.route)}
            session={spec.session}
            surface={surface}
          />
        }
        family="admin"
        title={spec.title}
      >
        {spec.session.adminLevel === "agent" ? (
          <AgentHeader surface={surface} title={spec.title} />
        ) : (
          spec.staff.heading
        )}
        {specBody(spec, surface)}
        {pageGuideFooter(spec.guide, spec.route, surface)}
      </Layout>,
    );
  }
  /* jscpd:ignore-start -- conditional optional AdminPage props forwarding */
  return String(
    <AdminPage
      active={navActiveOf(spec.route)}
      session={spec.session}
      surface={surface}
      title={spec.title}
      {...(spec.theme !== undefined ? { theme: spec.theme } : {})}
      {...(spec.contentClassName !== undefined
        ? { contentClassName: spec.contentClassName }
        : {})}
      {...(spec.bodyClass !== undefined ? { bodyClass: spec.bodyClass } : {})}
      flash={spec.flash === undefined ? null : flashNotice(spec.flash)}
      headExtra={spec.headExtra}
      {...(spec.actions !== undefined ? { actions: spec.actions } : {})}
    >
      {/* jscpd:ignore-end */}
      {specBody(spec, surface)}
      {pageGuideFooter(spec.guide, spec.route, surface)}
    </AdminPage>,
  );
};
