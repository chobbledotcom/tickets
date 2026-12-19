// effects: pure
/**
 * Resource-level admin page factory: one config object becomes a list page and
 * a create page. A resource declares only the pages it has. The delete pages
 * come from `DELETE_PAGES` in `delete-page.tsx`.
 *
 * Fields come from a `renderFields` callback and not a `Field[]`, so a form
 * that is not a field list — the attendee-status checkboxes — still fits.
 */

import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import { navEntryAtOrNull } from "#shared/admin-surface/faces.ts";
import type {
  AdminDestinationId,
  AdminPathParams,
  AdminRecordDestinationId,
} from "#shared/admin-surface/ids.ts";
import { adminPath, adminPattern } from "#shared/admin-surface.ts";
import type { Field } from "#shared/forms/field.ts";
import { renderFields } from "#shared/forms/rendering.tsx";
import type { FieldValues } from "#shared/forms/values.ts";
import type {
  AdminRecord,
  FullRowOf,
  ListRowOf,
  RecordShape,
} from "#shared/rest/record.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import {
  type AdminPageListPart,
  renderAdminPageSpec,
} from "#templates/admin/admin-page-spec.tsx";
import { catalogStemOf } from "#templates/admin/delete-page.tsx";
import type { GuideSectionId } from "#templates/admin/guide/anchors.ts";
import { WritableLink, WritableOnly } from "#templates/admin/writable-only.tsx";
import { ActionButton } from "#templates/components/actions.tsx";
import { AdminSaveForm } from "#templates/components/admin-form.tsx";
import { FormSections } from "#templates/components/aggregate-sections.tsx";
import { HeadedContent } from "#templates/components/prose-heading.tsx";
import { SurfaceLink } from "#templates/components/surface-link.tsx";
import {
  translatedTableColumn,
  translatedTableHeader,
} from "#templates/components/translated-table-column.ts";
import type { AdminSession } from "#types";

/** The catalog key of each list and create page label. The resource key
 *  supplies every key: `<resource>.add.heading`, `<resource>.add.submit`,
 *  `<resource>.add.title`, and the shared noun `terms.<resource>`. The delete
 *  pages read their labels from `DELETE_PAGES`. */
const LABEL_KEYS = {
  addHeading: (resource) => `${resource}.add.heading`,
  addSubmit: (resource) => `${resource}.add.submit`,
  addTitle: (resource) => `${resource}.add.title`,
  listTitle: (resource) => `terms.${resource}`,
} satisfies Record<string, (resource: string) => string>;

/** The name of one page label. */
type PageLabel = keyof typeof LABEL_KEYS;

/** One page label. Each page reads only its own labels, so a resource
 *  without a create page needs no create keys. */
const pageLabel = (resource: string, label: PageLabel): string =>
  t(LABEL_KEYS[label](resource));

/** One catalog sentence as a paragraph: the usual intro or empty note. */
export const catalogParagraph = (key: string): JSX.Element => <p>{t(key)}</p>;

/** The create fields of a resource whose form draws itself with no values. */
export const formFields =
  (getForm: () => { render: () => string }) => (): JSX.Element => (
    <Raw html={getForm().render()} />
  );

/** Group the declared fields by task without changing how each box draws its value. */
export const groupedRecordFields = <T extends Field>(
  fields: readonly T[],
  sectionKey: (field: T) => string,
  values: FieldValues = {},
): JSX.Element => (
  <FormSections
    sections={Array.from(
      Map.groupBy(fields, (field) => sectionKey(field)),
      ([key, group]) => ({
        children: <Raw html={renderFields(group, values)} />,
        legend: t(key),
      }),
    )}
  />
);

/** A list part without its rows, its context, and its empty note, kept apart
 *  for each shape of the list. */
type ListPartFacet<TRow, Part = AdminPageListPart<TRow>> = Part extends unknown
  ? Omit<Part, "context" | "empty" | "items">
  : never;

/** The list-page facet of a resource: the spec's list part without its rows,
 *  plus the Add button and the guide link. */
export type ResourceList<TRow> = ListPartFacet<TRow> & {
  /** The catalog key of the Add button, which opens the create page. A
   *  resource whose section sub-nav links the create page has none. */
  add?: string;
  /** Empty-state markup when the list has no rows (nothing when omitted). */
  empty?: Child;
  /** Optional extra action buttons placed beside the Add button. */
  extraActions?: Child;
  /** The guide section that the link under the list opens. */
  guide?: GuideSectionId | true;
};

/** A resource's pages: each facet it declares becomes one page. */
export type AdminResourcePagesConfig<
  TEntity extends { id: number },
  TRow = TEntity,
> = {
  /** The list route that the nav marks for the pages. */
  route: AdminDestinationId;
  /** Base collection path (for example "/admin/holidays"). */
  basePath: string;
  /** The catalog key that names every page label (see `LABEL_KEYS`). */
  resource: string;
  /** The list page. */
  list?: ResourceList<TRow>;
  /** The create page's fields. The page draws the heading and the submit
   *  button around them. */
  renderFields?: () => Child;
  fieldLayout?: "sections";
};

/** A "Name" column whose text links to the row's edit page (shown as plain
 *  text when the page is read-only). `editHref` and `name` both read the row. */
export const writableNameColumn = <TEntity,>(
  editHref: (entity: TEntity) => string,
  name: (entity: TEntity) => string,
): TableColumn<TEntity> => ({
  cell: (entity) => (
    <WritableLink href={editHref(entity)}>{name(entity)}</WritableLink>
  ),
  header: translatedTableHeader("common.name"),
});

/** A "Name" column whose text links to the row's admin route when the viewer's
 *  surface allows it, and shows bare text otherwise. Pass `gate` when the
 *  target route is a read-page shell around an edit-only view. */
export const destinationNameColumn = <
  Id extends AdminRecordDestinationId,
  TEntity extends { id: number; name: string },
>(
  route: Id,
  surface: AdminSurfaceContext,
  gate?: AdminDestinationId,
): TableColumn<TEntity> =>
  translatedTableColumn("common.name", (entity) => (
    <SurfaceLink
      gate={gate}
      params={{ id: entity.id } as AdminPathParams<Id>}
      route={route}
      surface={surface}
    >
      {entity.name}
    </SurfaceLink>
  ));

/** A table column whose link opens a row's admin page even in read-only mode. */
export const recordLinkColumn = <TEntity, Id extends AdminRecordDestinationId>(
  labelKey: string,
  route: Id,
  idOf: (entity: TEntity) => number,
  labelOf: (entity: TEntity) => string,
): TableColumn<TEntity> =>
  translatedTableColumn(labelKey, (entity) => (
    <a href={adminPath(route, { id: idOf(entity) } as AdminPathParams<Id>)}>
      {labelOf(entity)}
    </a>
  ));

/** The Actions column whose link opens the row's delete page. */
export const deleteLinkColumn = <TEntity,>(
  href: (entity: TEntity) => string,
): TableColumn<TEntity> =>
  translatedTableColumn("common.actions", (entity) => (
    <WritableLink href={href(entity)}>{t("common.delete")}</WritableLink>
  ));

/** The rows, the session, and the notices of a resource list page, in the
 *  order that the record list route passes them. */
export type AdminListPage<TEntity> = (
  entities: TEntity[],
  session: AdminSession,
  success?: string,
  error?: string,
) => string;

export interface AdminResourcePages<
  TEntity extends { id: number },
  TRow = TEntity,
> {
  listPage: AdminListPage<TRow>;
  newPage: (session: AdminSession, error?: string) => string;
}

/** The page that each facet builds. */
type FacetPage = {
  list: "listPage";
  renderFields: "newPage";
};

/** The pages of a config: one page for each facet that it declares. */
export type ResourcePagesOf<
  Config,
  TEntity extends { id: number },
  TRow,
> = Pick<
  AdminResourcePages<TEntity, TRow>,
  FacetPage[keyof Config & keyof FacetPage]
>;

/** What a record supplies: the paths of its list destination, and the catalog
 *  stem of its delete page. */
type RecordPaths = Pick<
  AdminResourcePagesConfig<never>,
  "basePath" | "resource" | "route"
>;

/** Build the pages from a record's declaration. The page path and the nav key
 *  come from the record's list destination. */
export const defineRecordPages = <
  Shape extends RecordShape,
  Config extends Omit<
    AdminResourcePagesConfig<FullRowOf<Shape>, ListRowOf<Shape>>,
    keyof RecordPaths
  >,
>(
  record: AdminRecord<Shape>,
  config: Config,
): ResourcePagesOf<Config & RecordPaths, FullRowOf<Shape>, ListRowOf<Shape>> =>
  defineAdminResourcePages<
    FullRowOf<Shape>,
    ListRowOf<Shape>,
    Config & RecordPaths
  >({
    basePath: adminPattern(record.list),
    resource: catalogStemOf(record),
    route: record.list,
    ...config,
  });

/** The Add button of a list page, hidden in read-only mode. */
export const addButton = (href: string, labelKey: string): JSX.Element => (
  <WritableOnly>
    <ActionButton href={href} icon="plus">
      {t(labelKey)}
    </ActionButton>
  </WritableOnly>
);

/** Build the pages that a resource's facets declare. A page reads its facet
 *  only when the config declares it, so each cast below holds. */
export const defineAdminResourcePages = <
  TEntity extends { id: number },
  TRow,
  Config extends AdminResourcePagesConfig<TEntity, TRow>,
>(
  config: Config,
): ResourcePagesOf<Config, TEntity, TRow> => {
  const label = (name: PageLabel): string => pageLabel(config.resource, name);
  const newPath = `${config.basePath}/new`;
  const listPage: AdminListPage<TRow> = (rows, session, success, error) => {
    const { add, empty, extraActions, guide, ...list } =
      config.list as ResourceList<TRow>;
    const actions =
      add === undefined ? (
        extraActions
      ) : (
        <>
          {addButton(newPath, add)}
          {extraActions}
        </>
      );
    return renderAdminPageSpec({
      ...(actions === undefined ? {} : { actions }),
      flash: { error, success },
      guide,
      list: { ...list, empty, items: rows },
      route: config.route,
      session,
      title: label("listTitle"),
    });
  };

  // The create page marks the create link in the nav when a section's
  // sub-nav holds one.
  const newPage = (session: AdminSession, error?: string): string =>
    renderAdminPageSpec({
      body: (
        <HeadedContent heading={label("addHeading")}>
          <AdminSaveForm
            action={config.basePath}
            {...(config.fieldLayout === "sections"
              ? { layout: "sections" as const }
              : { legend: label("addHeading") })}
            submitIcon="plus"
            submitLabel={label("addSubmit")}
          >
            {(config.renderFields as () => Child)()}
          </AdminSaveForm>
        </HeadedContent>
      ),
      flash: { error },
      route: navEntryAtOrNull(newPath) ?? config.route,
      session,
      title: label("addTitle"),
    });
  return {
    ...(config.list === undefined ? {} : { listPage }),
    ...(config.renderFields === undefined ? {} : { newPage }),
  } as ResourcePagesOf<Config, TEntity, TRow>;
};

/** The list and create pages of a record whose create page draws one form,
 *  built for each request. The list links the guide. Its catalog keys name
 *  the optional Add button, the intro, and the note for no rows.
 *  A form that draws its own sections names the `sections` layout. */
export const guidedFormPages =
  <Shape extends RecordShape>(
    record: AdminRecord<Shape>,
    getForm: () => { render: () => string },
    getColumns: () => TableColumn<ListRowOf<Shape>>[],
    { intro, none, ...add }: { add?: string; intro: string; none: string },
    fieldLayout?: "sections",
    extraActions?: () => Child,
  ) =>
  (): AdminResourcePages<FullRowOf<Shape>, ListRowOf<Shape>> =>
    defineRecordPages(record, {
      ...(fieldLayout === undefined ? {} : { fieldLayout }),
      list: {
        ...add,
        columns: getColumns(),
        empty: catalogParagraph(none),
        ...(extraActions === undefined ? {} : { extraActions: extraActions() }),
        guide: true,
        intro: catalogParagraph(intro),
      },
      renderFields: formFields(getForm),
    });

/** The list and create renders that a record's routes take. The pages are
 *  built for each request, because their labels read the catalog. */
export const pageRenders = <TEntity extends { id: number }, TRow>(
  getPages: () => AdminResourcePages<TEntity, TRow>,
) => ({
  renderList: (...args: Parameters<AdminListPage<TRow>>) =>
    getPages().listPage(...args),
  renderNew: (session: AdminSession, error?: string) =>
    getPages().newPage(session, error),
});
