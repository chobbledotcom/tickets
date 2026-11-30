/**
 * Resource-level admin page factory: one config object becomes a list page, a
 * create page, and a type-the-name delete confirmation page.
 *
 * Fields come from a `renderFields` callback and not a `Field[]`, so a form
 * that is not a field list — the attendee-status checkboxes — still fits.
 */

import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminPattern } from "#shared/admin-surface.ts";
import type {
  AdminRecord,
  FullRowOf,
  RecordShape,
} from "#shared/rest/record.ts";
import type {
  ReorderColumnOptions,
  TableColumn,
} from "#shared/tables/column.ts";
import { errorAdminPage } from "#templates/admin/admin-page.tsx";
import {
  type FlashPageRenderer,
  renderAdminPageSpec,
} from "#templates/admin/admin-page-spec.tsx";
import {
  type RecordDeleteRoute,
  type RecordDeleteSpec,
  recordDeletePage,
  recordDeleteRoute,
} from "#templates/admin/delete-page.tsx";
import type { NavActive } from "#templates/admin/nav.tsx";
import { WritableLink, WritableOnly } from "#templates/admin/writable-only.tsx";
import { ActionButton, GuideFooter } from "#templates/components/actions.tsx";
import { SaveForm } from "#templates/components/save-form.tsx";
import {
  translatedTableColumn,
  translatedTableHeader,
} from "#templates/components/translated-table-column.ts";
import type { AdminSession } from "#types";

/** A resource's page labels. */
export type ResourceLabels = {
  listTitle: string;
  addTitle: string;
  addHeading: string;
  addSubmit: string;
};

/** One resource's list and create labels. The catalog keys follow one scheme,
 *  so the resource key supplies every label: `<resource>.add.heading`,
 *  `<resource>.add.submit`, `<resource>.add.title`, and the shared noun
 *  `terms.<resource>`. `recordDeletePage` reads the delete labels. */
export const pageLabels = (resource: string): ResourceLabels => ({
  addHeading: t(`${resource}.add.heading`),
  addSubmit: t(`${resource}.add.submit`),
  addTitle: t(`${resource}.add.title`),
  listTitle: t(`terms.${resource}`),
});

/** The list-page facet of a resource: its table columns, empty-state markup,
 *  and optional intro/action-row content. Omitted entirely by resources whose
 *  list page is hand-rolled (logistics), which never call `listPage`. */
export type ResourceList<TEntity> = {
  columns: readonly TableColumn<TEntity>[];
  /** Optional move controls, hidden with their column in read-only mode. */
  reorder?: ReorderColumnOptions<TEntity>;
  /** Empty-state markup when the list has no rows (nothing when omitted). */
  empty?: Child;
  /** Optional intro markup rendered before the table (e.g. a prose heading). */
  intro?: Child;
  /** Action-row contents (e.g. an "Add" button). */
  actions: JSX.Element;
  /** Optional guide link rendered at the very bottom of the list body. */
  guideFooter?: Child;
};

/** The list facet of a record that an Add button creates. It holds the
 *  button, the table, the note for no rows, and the guide link. */
export const listWithAddButton = <TEntity,>(config: {
  add: { label: string; route: AdminDestinationId };
  columns: readonly TableColumn<TEntity>[];
  empty: string;
  guide: { anchor: string; label: string };
  intro?: Child;
}): ResourceList<TEntity> => ({
  actions: (
    <ActionButton href={adminPattern(config.add.route)} icon="plus">
      {config.add.label}
    </ActionButton>
  ),
  columns: config.columns,
  empty: <p>{config.empty}</p>,
  guideFooter: (
    <GuideFooter href={`${adminPattern("guide")}#${config.guide.anchor}`}>
      {config.guide.label}
    </GuideFooter>
  ),
  ...(config.intro === undefined ? {} : { intro: config.intro }),
});

/** The list page of a record resource: the Add button, the table, the note
 *  for no rows, the guide link, and optional intro. `pageLabels` names the
 *  other pages from the same resource key. */
export type ResourceListConfig<TEntity> = {
  addLabelKey: string;
  columns: readonly TableColumn<TEntity>[];
  emptyKey: string;
  guideAnchor: string;
  intro?: Child;
  introKey?: string;
  resource: string;
  route: AdminDestinationId;
};

export const resourceListWithAddButton = <TEntity,>(
  config: ResourceListConfig<TEntity>,
): ResourceList<TEntity> =>
  listWithAddButton({
    add: { label: t(config.addLabelKey), route: config.route },
    columns: config.columns,
    empty: t(config.emptyKey),
    guide: {
      anchor: config.guideAnchor,
      label: t(`${config.resource}.guide_link`),
    },
    ...(config.intro !== undefined
      ? { intro: config.intro }
      : config.introKey === undefined
        ? {}
        : { intro: <p>{t(config.introKey)}</p> }),
  });

export const recordPageConfig = <TEntity extends { id: number }>(
  resource: string,
  columns: readonly TableColumn<TEntity>[],
  list: Omit<ResourceListConfig<TEntity>, "columns">,
  deleteSpec: RecordDeleteSpec<TEntity>,
  renderFields: (entity: TEntity | undefined) => Child,
): RecordPagesConfig<TEntity> => ({
  delete: deleteSpec,
  labels: pageLabels(resource),
  list: resourceListWithAddButton({ ...list, columns }),
  renderFields,
});

export type AdminResourcePagesConfig<TEntity extends { id: number }> = {
  /** The nav `active` key (e.g. "/admin/settings"). */
  active: NavActive;
  /** Base collection path (e.g. "/admin/holidays"). */
  basePath: string;
  labels: ResourceLabels;
  /** The list-page facet (columns + empty state + optional intro/actions).
   *  Omitted by resources whose list page is hand-rolled (logistics). */
  list?: ResourceList<TEntity>;
  /** Render the create form fields. */
  renderFields: (entity: TEntity | undefined) => Child;
  delete: RecordDeleteSpec<TEntity> & { route: RecordDeleteRoute };
};

/** What a record declares for its pages. The record gives the paths. */
export type RecordPagesConfig<TEntity extends { id: number }> = Omit<
  AdminResourcePagesConfig<TEntity>,
  "active" | "basePath" | "delete"
> & { delete: RecordDeleteSpec<TEntity> };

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
  key: "name",
});

/** The Actions column whose link opens the row's delete page. */
export const deleteLinkColumn = <TEntity,>(
  href: (entity: TEntity) => string,
): TableColumn<TEntity> =>
  translatedTableColumn("actions", "common.actions", (entity) => (
    <WritableLink href={href(entity)}>{t("common.delete")}</WritableLink>
  ));

/** The shape every resource list page shares: the rows to show, then the same
 *  session + optional error/success flashes every flash-carrying admin page
 *  takes. */
export type AdminListPage<TEntity> = (
  entities: TEntity[],
  ...args: Parameters<FlashPageRenderer>
) => string;

export interface AdminResourcePages<TEntity extends { id: number }> {
  deletePage: (
    entity: TEntity,
    session: AdminSession,
    error?: string,
  ) => string;
  listPage: AdminListPage<TEntity>;
  newPage: (session: AdminSession, error?: string) => string;
}

/** Build the standard pages from a record's declaration. The page path, the
 *  nav key, and the delete route come from the record's list destination. */
export const defineRecordPages = <Shape extends RecordShape>(
  record: AdminRecord<Shape>,
  config: RecordPagesConfig<FullRowOf<Shape>>,
): AdminResourcePages<FullRowOf<Shape>> =>
  defineAdminResourcePages({
    active: adminPattern(record.list),
    basePath: adminPattern(record.list),
    ...config,
    delete: { ...config.delete, route: recordDeleteRoute(record.list) },
  });

/** Build the standard list/new/delete pages for a resource. */
export const defineAdminResourcePages = <TEntity extends { id: number }>(
  config: AdminResourcePagesConfig<TEntity>,
): AdminResourcePages<TEntity> => {
  const listPage: AdminListPage<TEntity> = (
    entities,
    session,
    error,
    success,
  ) => {
    // listPage is only called by resources that declare a `list` facet.
    const list = config.list as ResourceList<TEntity>;
    return renderAdminPageSpec({
      actions: <WritableOnly>{list.actions}</WritableOnly>,
      active: config.active,
      flash: { error, success },
      list: {
        columns: list.columns,
        empty: list.empty,
        guideFooter: list.guideFooter,
        intro: list.intro,
        items: entities,
        reorder: list.reorder,
      },
      session,
      title: config.labels.listTitle,
    });
  };

  const newPage = (session: AdminSession, error?: string): string =>
    errorAdminPage(config.labels.addTitle, config.active)(session, error)(
      <SaveForm
        action={config.basePath}
        submitIcon="plus"
        submitLabel={config.labels.addSubmit}
      >
        <h1>{config.labels.addHeading}</h1>
        {config.renderFields(undefined)}
      </SaveForm>,
    );
  const { route, ...deleteSpec } = config.delete;
  const deletePage = recordDeletePage(route, deleteSpec);

  return { deletePage, listPage, newPage };
};
