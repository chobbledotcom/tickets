/**
 * Resource-level admin page factory: one config object becomes a list page, a
 * create page, and a type-the-name delete confirmation page. A resource
 * declares only the pages it has.
 *
 * Fields come from a `renderFields` callback and not a `Field[]`, so a form
 * that is not a field list — the attendee-status checkboxes — still fits.
 */

import { mapValues } from "@std/collections";
import { t } from "#i18n";
import { type Child, Raw } from "#jsx/jsx-runtime.ts";
import { isSubNavLink } from "#shared/admin-pages.ts";
import type {
  AdminPathParams,
  AdminRecordDestinationId,
} from "#shared/admin-surface/ids.ts";
import { adminPath, adminPattern } from "#shared/admin-surface.ts";
import { isReadOnly } from "#shared/env.ts";
import type {
  AdminRecord,
  FullRowOf,
  ListRowOf,
  RecordShape,
} from "#shared/rest/record.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { errorAdminPage } from "#templates/admin/admin-page.tsx";
import {
  type AdminPageListPart,
  renderAdminPageSpec,
} from "#templates/admin/admin-page-spec.tsx";
import {
  entityDeletePage,
  type TCall,
} from "#templates/admin/confirm-page.tsx";
import type { NavActive } from "#templates/admin/nav.tsx";
import { WritableLink, WritableOnly } from "#templates/admin/writable-only.tsx";
import {
  ActionButton,
  guideFooterFor,
} from "#templates/components/actions.tsx";
import { SaveForm } from "#templates/components/save-form.tsx";
import {
  translatedTableColumn,
  translatedTableHeader,
} from "#templates/components/translated-table-column.ts";
import type { AdminSession } from "#types";

/** The type-the-name fields of a delete spec: the label above the input and
 * the prompt paragraph, both naming the entity. */
export const confirmByName = (labelKey: string, promptKey: string) => ({
  label: t(labelKey),
  name: (entity: { name: string }) => entity.name,
  prompt: (entity: { name: string }) => ({
    args: { name: entity.name },
    key: promptKey,
  }),
});

/** A delete confirmation spec, parameterised by the entity. */
export type DeleteSpec<TEntity> = {
  /** The name the operator must type to confirm (also the ConfirmForm target). */
  name: (entity: TEntity) => string;
  /** ConfirmForm label ("type X to confirm"). */
  label: string;
  /** A `<Raw html={t(...)}/>` "this will delete X" warning paragraph. */
  confirm?: (entity: TEntity) => TCall;
  /** A plain-text confirm prompt paragraph. */
  prompt?: (entity: TEntity) => TCall;
  /** Extra body inside the ConfirmForm (e.g. a `<p>{t(…, {name})}</p>`). */
  children?: (entity: TEntity) => Child;
  /** Whether to style the form as dangerous. */
  danger: boolean;
};

/** The usual delete spec: type the entity's name. The page's resource key
 *  names the three catalog keys. `confirmName` can differ when the warning
 *  shows escaped HTML. */
export const confirmDeleteSpec =
  <TEntity,>(config: {
    confirmName?: (entity: TEntity) => string;
    name: (entity: TEntity) => string;
  }) =>
  (resource: string): DeleteSpec<TEntity> => {
    const confirmName = config.confirmName ?? config.name;
    return {
      confirm: (entity) => ({
        args: { name: confirmName(entity) },
        key: `${resource}.delete.confirm`,
      }),
      danger: true,
      label: t(`${resource}.delete.confirm_label`),
      name: config.name,
      prompt: (entity) => ({
        args: { name: config.name(entity) },
        key: `${resource}.delete.confirm_prompt`,
      }),
    };
  };

/** The catalog key of each page label. The resource key supplies every key:
 *  `<resource>.add.heading`, `<resource>.add.submit`, `<resource>.add.title`,
 *  `<resource>.delete.heading`, `<resource>.delete.submit`, and the shared
 *  noun `terms.<resource>`. */
const LABEL_KEYS = {
  addHeading: (resource) => `${resource}.add.heading`,
  addSubmit: (resource) => `${resource}.add.submit`,
  addTitle: (resource) => `${resource}.add.title`,
  deleteButton: (resource) => `${resource}.delete.submit`,
  deleteTitle: (resource) => `${resource}.delete.heading`,
  listTitle: (resource) => `terms.${resource}`,
} satisfies Record<string, (resource: string) => string>;

/** The name of one page label. */
type PageLabel = keyof typeof LABEL_KEYS;

/** One resource's six page labels. */
export const pageLabels = (resource: string): Record<PageLabel, string> =>
  mapValues(LABEL_KEYS, (key) => t(key(resource)));

/** One page label. Each page reads only its own labels, so a resource
 *  without a delete page needs no delete keys. */
const pageLabel = (resource: string, label: PageLabel): string =>
  t(LABEL_KEYS[label](resource));

/** One catalog sentence as a paragraph: the usual intro or empty note. */
export const catalogParagraph = (key: string): JSX.Element => <p>{t(key)}</p>;

/** The create fields of a resource whose form draws itself with no values. */
export const formFields =
  (getForm: () => { render: () => string }) => (): JSX.Element => (
    <Raw html={getForm().render()} />
  );

/** A list part without its rows, its context, its empty note, and its guide
 *  footer, kept apart for each shape of the list. */
type ListPartFacet<TRow, Part = AdminPageListPart<TRow>> = Part extends unknown
  ? Omit<Part, "context" | "empty" | "guideFooter" | "items">
  : never;

/** The list-page facet of a resource: the spec's list part without its rows,
 *  plus the Add button and the guide link. */
export type ResourceList<TRow> = ListPartFacet<TRow> & {
  /** The catalog key of the Add button, which opens the create page. A
   *  resource whose section sub-nav links the create page has none. */
  add?: string;
  /** Empty-state markup when the list has no rows (nothing when omitted). */
  empty?: Child;
  /** The guide section that the footer links. The link text is
   *  `<resource>.guide_link`. Only staff see the link, because the guide
   *  refuses the other roles. */
  guide?: string;
};

/** A resource's pages: each facet it declares becomes one page. */
export type AdminResourcePagesConfig<
  TEntity extends { id: number },
  TRow = TEntity,
> = {
  /** The nav `active` key (e.g. "/admin/settings"). */
  active: NavActive;
  /** Base collection path (e.g. "/admin/holidays"). */
  basePath: string;
  /** The catalog key that names every page label (see `pageLabels`). */
  resource: string;
  /** The list page. */
  list?: ResourceList<TRow>;
  /** The create page's fields. The page draws the heading and the submit
   *  button around them. */
  renderFields?: () => Child;
  /** The delete confirmation page, or the spec that the resource key names. */
  delete?: DeleteSpec<TEntity> | ((resource: string) => DeleteSpec<TEntity>);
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
  key: "name",
});

/** A "Name" column whose text links to the row's edit page at `route`. The
 *  edit page refuses read-only mode, so that mode shows bare text. */
export const editNameColumn = <
  Id extends AdminRecordDestinationId,
  TEntity extends { id: number; name: string },
>(
  route: Id,
): TableColumn<TEntity> =>
  translatedTableColumn("name", "common.name", (entity) =>
    isReadOnly() ? (
      entity.name
    ) : (
      <a href={adminPath(route, { id: entity.id } as AdminPathParams<Id>)}>
        {entity.name}
      </a>
    ),
  );

/** The Actions column whose link opens the row's delete page. */
export const deleteLinkColumn = <TEntity,>(
  href: (entity: TEntity) => string,
): TableColumn<TEntity> =>
  translatedTableColumn("actions", "common.actions", (entity) => (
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
  deletePage: (
    entity: TEntity,
    session: AdminSession,
    error?: string,
  ) => string;
  listPage: AdminListPage<TRow>;
  newPage: (session: AdminSession, error?: string) => string;
}

/** The page that each facet builds. */
type FacetPage = {
  delete: "deletePage";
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

/** The paths that a record's list destination supplies. */
type RecordPaths = Pick<AdminResourcePagesConfig<never>, "active" | "basePath">;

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
    active: adminPattern(record.list),
    basePath: adminPattern(record.list),
    ...config,
  });

/** The Add button of a list page, hidden in read-only mode. */
const addButton = (href: string, labelKey: string): JSX.Element => (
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
    const { add, empty, guide, ...list } = config.list as ResourceList<TRow>;
    return renderAdminPageSpec({
      ...(add === undefined ? {} : { actions: addButton(newPath, add) }),
      active: config.active,
      flash: { error, success },
      list: {
        ...list,
        empty,
        guideFooter:
          guide === undefined
            ? undefined
            : guideFooterFor(
                `${adminPattern("guide")}#${guide}`,
                `${config.resource}.guide_link`,
                session.adminLevel,
              ),
        items: rows,
      },
      session,
      title: label("listTitle"),
    });
  };

  // The create page marks the create link in the nav when a section's
  // sub-nav holds one.
  const newPage = (session: AdminSession, error?: string): string =>
    errorAdminPage(
      label("addTitle"),
      isSubNavLink(newPath) ? newPath : config.active,
    )(
      session,
      error,
    )(
      <SaveForm
        action={config.basePath}
        submitIcon="plus"
        submitLabel={label("addSubmit")}
      >
        <h1>{label("addHeading")}</h1>
        {(config.renderFields as () => Child)()}
      </SaveForm>,
    );
  const facet = config.delete as NonNullable<
    AdminResourcePagesConfig<TEntity>["delete"]
  >;
  const del = typeof facet === "function" ? facet(config.resource) : facet;
  const deletePage = entityDeletePage((entity: TEntity) => {
    const confirm = del.confirm?.(entity);
    const prompt = del.prompt?.(entity);
    const children = del.children?.(entity);
    return {
      action: `${config.basePath}/${entity.id}/delete`,
      active: config.active,
      buttonText: label("deleteButton"),
      danger: del.danger,
      heading: label("deleteTitle"),
      label: del.label,
      name: del.name(entity),
      title: label("deleteTitle"),
      ...(confirm !== undefined ? { confirm } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(children !== undefined ? { children } : {}),
    };
  });

  return {
    ...(config.list === undefined ? {} : { listPage }),
    ...(config.renderFields === undefined ? {} : { newPage }),
    ...(config.delete === undefined ? {} : { deletePage }),
  } as ResourcePagesOf<Config, TEntity, TRow>;
};
