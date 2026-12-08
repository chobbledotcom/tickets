// effects: pure
/**
 * The admin delete confirmation pages. One table holds what each page shows,
 * keyed by its delete route, and one builder turns an entry into a page.
 * Every label reads a catalog key under `<resource>.delete.`: `heading`,
 * `submit`, `confirm_label`, `title`, and each paragraph.
 */

import { mapValues } from "@std/collections";
import { t } from "#i18n";
import { escapeHtml } from "#jsx/escape-html.ts";
import type { Child } from "#jsx/jsx-runtime.ts";
import type {
  AdminDestinationId,
  AdminPathParams,
  AdminRecordDestinationId,
} from "#shared/admin-surface/ids.ts";
import { adminPath } from "#shared/admin-surface.ts";
import { bindFirst } from "#shared/fp-bind.ts";
import {
  deleteDestinationFor,
  type RecordSurface,
} from "#shared/rest/record-contract.ts";
import {
  type ConfirmPageProps,
  entityDeletePage,
} from "#templates/admin/confirm-page.tsx";
import type { AdminSession } from "#types";

/** The paragraphs a delete page can show, in page order: the warning above
 *  the heading, then the confirm, the note, and the prompt. Each one reads
 *  the catalog key `<resource>.delete.<paragraph>`. */
export type DeleteParagraph = "warning" | "confirm" | "note" | "prompt";

/** What one delete page shows. */
type DeletePageData = {
  readonly resource: string;
  /** The page that the nav marks. */
  readonly list: AdminDestinationId;
  readonly paragraphs: readonly DeleteParagraph[];
  /** The browser title reads `<resource>.delete.title`, not the heading. */
  readonly namedTitle?: true;
  readonly heading?: false;
  readonly danger?: false;
};

/* jscpd:ignore-start -- static data, not code */
const DELETE_PAGES = {
  answerDelete: {
    list: "questions",
    paragraphs: ["warning", "prompt"],
    resource: "questions.answer",
  },
  apiKeyDelete: {
    heading: false,
    list: "apiKeys",
    namedTitle: true,
    paragraphs: ["warning", "prompt"],
    resource: "api_keys",
  },
  attributeDelete: {
    list: "attributes",
    paragraphs: ["warning", "prompt"],
    resource: "attributes",
  },
  attributeOptionDelete: {
    list: "attributes",
    paragraphs: ["warning", "prompt"],
    resource: "attributes.option",
  },
  builtSiteDelete: {
    danger: false,
    list: "builtSites",
    paragraphs: ["confirm", "prompt"],
    resource: "built_sites",
  },
  emailTemplateDelete: {
    list: "emails",
    paragraphs: ["confirm", "prompt"],
    resource: "bulk_email.template",
  },
  groupDelete: {
    danger: false,
    list: "groups",
    paragraphs: ["confirm", "note", "prompt"],
    resource: "groups",
  },
  holidayDelete: {
    danger: false,
    list: "holidays",
    paragraphs: ["confirm", "prompt"],
    resource: "holidays",
  },
  imageDelete: {
    heading: false,
    list: "images",
    namedTitle: true,
    paragraphs: [],
    resource: "images",
  },
  listingDelete: {
    heading: false,
    list: "home",
    namedTitle: true,
    paragraphs: ["confirm", "prompt"],
    resource: "listings_table",
  },
  logisticsDelete: {
    danger: false,
    list: "logistics",
    paragraphs: ["confirm", "prompt"],
    resource: "logistics",
  },
  modifierDelete: {
    danger: false,
    list: "modifiers",
    paragraphs: ["confirm", "prompt"],
    resource: "modifiers",
  },
  newsDelete: { list: "news", paragraphs: ["prompt"], resource: "news" },
  questionDelete: {
    list: "questions",
    paragraphs: ["warning", "prompt"],
    resource: "questions",
  },
  redirectDelete: {
    list: "redirects",
    paragraphs: ["confirm", "prompt"],
    resource: "redirects",
  },
  reviewDelete: {
    list: "siteReviews",
    paragraphs: ["confirm", "prompt"],
    resource: "reviews",
  },
  sitePageDelete: {
    list: "sitePages",
    paragraphs: ["prompt"],
    resource: "site.pages",
  },
  statusDelete: {
    danger: false,
    list: "statuses",
    paragraphs: ["confirm"],
    resource: "statuses",
  },
  stockLocationDelete: {
    list: "stockLocations",
    paragraphs: ["confirm", "prompt"],
    resource: "stock.location",
  },
  userDelete: {
    list: "users",
    namedTitle: true,
    paragraphs: ["confirm", "prompt"],
    resource: "users",
  },
} as const satisfies Partial<Record<AdminDestinationId, DeletePageData>>;
/* jscpd:ignore-end */

/** A delete route that has a page. */
export type DeleteRoute = keyof typeof DELETE_PAGES;

/** The catalog stem of a record: the `resource` of its delete page. */
export const catalogStemOf = (record: RecordSurface): string => {
  const route = deleteDestinationFor(record);
  const pages: Readonly<Partial<Record<AdminDestinationId, DeletePageData>>> =
    DELETE_PAGES;
  const page = pages[route];
  if (page === undefined) {
    throw new Error(`The delete route ${route} has no delete page`);
  }
  return page.resource;
};

/** The key of the delete button on a record's Actions tab. */
export const deleteLabelKeyOf = (record: RecordSurface): string =>
  `${catalogStemOf(record)}.delete.submit`;

/** The values that a catalog sentence fills in. */
type MessageArgs = Readonly<Record<string, string | number>>;

/** What one page reads from the entity that it deletes. */
export type DeleteEntitySpec<Entity, Id extends DeleteRoute> = {
  params: (entity: Entity) => AdminPathParams<Id>;
  /** The name to type. Every sentence receives it as `{name}`. */
  name: (entity: Entity) => string;
  /** More values for the sentences. */
  args?: (entity: Entity) => MessageArgs;
  /** Fields or notes below the paragraphs. */
  children?: (entity: Entity) => Child;
  /** Show the reason for refusal without a confirmation form. */
  disabled?: (entity: Entity) => boolean;
  /** The paragraphs of this page, in place of the table's. */
  paragraphs?: readonly DeleteParagraph[];
};

/** The confirm paragraph is HTML, so its text values arrive escaped. */
const htmlArg = (value: string | number): string | number =>
  typeof value === "string" ? escapeHtml(value) : value;

/** The page slots that the paragraphs fill. */
type ParagraphSlots = Pick<ConfirmPageProps, DeleteParagraph>;

/** How each paragraph fills its slot from its catalog key and values. */
const PARAGRAPH_SLOTS: {
  readonly [Paragraph in DeleteParagraph]: (
    key: string,
    args: MessageArgs,
  ) => ParagraphSlots[Paragraph];
} = {
  confirm: (key, args) => ({ args: mapValues(args, htmlArg), key }),
  note: (key, args) => ({ args, key }),
  prompt: (key, args) => ({ args, key }),
  warning: (key, args) => <p>{t(key, args)}</p>,
};

/** One paragraph of one page, as its slot entry. */
const paragraphSlot = (
  page: { args: MessageArgs; resource: string },
  paragraph: DeleteParagraph,
): [DeleteParagraph, ParagraphSlots[DeleteParagraph]] => [
  paragraph,
  PARAGRAPH_SLOTS[paragraph](`${page.resource}.delete.${paragraph}`, page.args),
];

/** A rendered delete page, as the routes call it. */
type DeletePage<Entity> = (
  entity: Entity,
  session: AdminSession,
  error?: string,
) => string;

/** Build the delete page of one route from its table entry. */
export const resourceDeletePage = <Entity, Id extends DeleteRoute>(
  route: Id,
  spec: DeleteEntitySpec<Entity, Id>,
): DeletePage<Entity> => {
  const page: DeletePageData = DELETE_PAGES[route];
  const label = (part: string): string => `${page.resource}.delete.${part}`;
  return entityDeletePage((entity: Entity) => {
    const name = spec.name(entity);
    const args = { ...spec.args?.(entity), name };
    const paragraphs: Partial<ParagraphSlots> = Object.fromEntries(
      (spec.paragraphs ?? page.paragraphs).map(
        bindFirst(paragraphSlot)({ args, resource: page.resource }),
      ),
    );
    const children = spec.children?.(entity);
    return {
      ...paragraphs,
      ...(page.heading === false ? {} : { heading: t(label("heading")) }),
      ...(children === undefined ? {} : { children }),
      action: adminPath(route, spec.params(entity)),
      buttonText: t(label("submit")),
      danger: page.danger ?? true,
      disabled: spec.disabled?.(entity),
      label: t(label("confirm_label")),
      name,
      route: page.list,
      title: t(label(page.namedTitle ? "title" : "heading"), args),
    };
  });
};

/** A delete route whose one path value is the record id. */
export type RecordDeleteRoute = Extract<DeleteRoute, AdminRecordDestinationId>;

/** What a record's delete page reads from the record. */
export type RecordDeleteSpec<Entity> = Omit<
  DeleteEntitySpec<Entity, RecordDeleteRoute>,
  "params"
>;

/** Build the delete page of a route that takes the record id. */
export const recordDeletePage = <Entity extends { id: number }>(
  route: RecordDeleteRoute,
  spec: RecordDeleteSpec<Entity>,
): DeletePage<Entity> =>
  resourceDeletePage(route, {
    ...spec,
    params: (entity: Entity) => ({ id: entity.id }),
  });

/** A row inside a parent record, as its delete page reads it. */
export type ParentRow<Parent> = {
  parent: Parent;
  row: { id: number; text: string };
};

/** The delete routes of a row inside a parent record. */
type RowDeleteRoute = "answerDelete" | "attributeOptionDelete";

/** The path values of each row delete route. */
const ROW_PATHS: {
  readonly [Id in RowDeleteRoute]: (
    parent: number,
    row: number,
  ) => AdminPathParams<Id>;
} = {
  answerDelete: (id, answerId) => ({ answerId, id }),
  attributeOptionDelete: (id, optionId) => ({ id, optionId }),
};

/** Build the delete page of a row. The row text is the name to type, and
 *  the sentences receive the parent name as `{parent}`. */
export const rowDeletePage = <
  Id extends RowDeleteRoute,
  Parent extends { id: number },
>(
  route: Id,
  parentName: (parent: Parent) => string,
): DeletePage<ParentRow<Parent>> =>
  resourceDeletePage(route, {
    args: ({ parent }: ParentRow<Parent>) => ({ parent: parentName(parent) }),
    name: ({ row }) => row.text,
    params: ({ parent, row }) => ROW_PATHS[route](parent.id, row.id),
  });

/** The name of a record that has one: the usual name to type. */
export const recordName = (record: { name: string }): string => record.name;
