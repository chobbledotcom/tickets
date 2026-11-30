/**
 * Admin JSON API routes for the site pages resource. The content pages
 * (site_pages rows) are addressed by id. The fixed pages (home, contact
 * and terms) are addressed by name. Site → Pages admits owners and
 * editors, so the JSON API matches.
 *
 * The content-page writes go through the shared site-page record, with this
 * module's own parent-change route beside it. A create carries its root order,
 * and the slug index moves with the slug. A delete clears the tree edges with
 * the row. The fixed pages are settings-backed. Their content is the public
 * page text, changed through the settings writers.
 */

import { logActivity } from "#db/activity-log.ts";
import { type TxScope, withTransaction } from "#db/client.ts";
import { readRows } from "#db/read.ts";
import { records } from "#db/record-table.ts";
import { from } from "#db/select/query.ts";
import { tables } from "#db/select/tables.ts";
import { settings } from "#db/settings.ts";
import {
  deleteSitePageWithEdges,
  getAllPageItems,
} from "#db/site-page-items.ts";
import {
  createSitePage,
  type SitePageWriteInput,
  updateSitePage,
} from "#db/site-pages.ts";
import { TransactionValidationError } from "#db/transaction.ts";
import { filter, map, pipe } from "#fp";
import { t } from "#i18n";
import { verifyIdentifierOrJsonError } from "#routes/admin/confirmation.ts";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { withAuth } from "#routes/auth.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type { AdminApiSitePage } from "#shared/admin-api-site-pages.ts";
import { snakeCaseKeys } from "#shared/column-names.ts";
import { sitePageRecord } from "#shared/records/site-pages.ts";
import type { CrudApiHandlers } from "#shared/rest/crud-api-types.ts";
import {
  apiEntityGate,
  parseAndValidate,
  type RowBodyHandler,
} from "#shared/rest/crud-parsers.ts";
import type { RecordShapeOf } from "#shared/rest/record.ts";
import {
  apiHandlerSet,
  recordApi,
  recordJsonPolicy,
} from "#shared/rest/record-api.ts";
import { transactionValidationMessageOrRethrow } from "#shared/rest/write-error.ts";
import type { Result } from "#shared/result.ts";
import type { SitePage, SitePageItem, SitePageNavRow } from "#types";
import {
  planParentChange,
  toFixedPageContent,
  toPageWrite,
} from "./api-site-pages-input.ts";

const ENTRY = ADMIN_API_RESOURCES["site-pages"];
const RESPONSE_KEY = "page";

/** The API's collection read: a client manages whole pages, so the list
 *  answers the full stored row. This is the resource's one whole-table read. */
const allPages = (): Promise<SitePage[]> =>
  readRows(from(tables.site_pages).sortedBy("sortOrder", "id").everyColumn());

/** The page-write audience: the roles the Site → Pages page declares, with
 *  API-key auth. The surface table is the one place the roles are written. */
const SITE_API = recordJsonPolicy(sitePageRecord);

/** Validate the mapped input, then run `run` with it. A mapping refusal
 *  answers its error response. */
const withValidated = async (
  raw: Result<SitePageWriteInput>,
  run: (input: SitePageWriteInput) => Promise<Response>,
): Promise<Response> => {
  const result = await parseAndValidate(raw);
  return result.ok ? run(result.input) : result.response;
};

// ─── Content-page reads ─────────────────────────────────────────

/** The child → parent map over the page edges: one page has at most one. */
const pageParents = (
  items: readonly SitePageItem[],
): ReadonlyMap<number, number> =>
  new Map(
    pipe(
      filter((item: SitePageItem) => item.itemType === "page"),
      map((item: SitePageItem) => [item.itemId, item.pageId] as const),
    )(items),
  );

const parentsNow = async (): Promise<ReadonlyMap<number, number>> =>
  pageParents(await getAllPageItems());

/** The API row for one stored page, under its column names. It is the stored
 *  record without its slug HMAC, plus the page it nests under (null at the
 *  top level). */
const toRow = (
  page: SitePage,
  parents: ReadonlyMap<number, number>,
): AdminApiSitePage => {
  const { slugIndex: _slugIndex, ...row } = page;
  return snakeCaseKeys({ ...row, parent: parents.get(page.id) ?? null });
};

/** The not-found answer the shared gate and the write path both use. */
const pageNotFound = (): Response =>
  apiErrorResponse(`${ENTRY.label} not found`, 404);

/** The gate every id-addressed route loads its page through. Its not-found is
 *  the same answer the write path gives a page that vanished mid-update. */
const pageGate = apiEntityGate(
  records.site_pages.find,
  ENTRY.label,
  SITE_API,
  pageNotFound,
);

/** Serve `handler` with the page the route's id param names. */
const withPage =
  (handler: RowBodyHandler<SitePage>): RouteHandlerFn =>
  (request, params) =>
    pageGate(request, params.pageId as number, handler);

// ─── Content-page handlers ──────────────────────────────────────

const handleList: RouteHandlerFn = (request) =>
  withAuth(request, SITE_API, async () => {
    const [pages, parents] = await Promise.all([allPages(), parentsNow()]);
    return jsonResponse({
      [ENTRY.path]: pages.map((page) => toRow(page, parents)),
    });
  });

const handleGet: RouteHandlerFn = withPage(async (page) =>
  jsonResponse({ [RESPONSE_KEY]: toRow(page, await parentsNow()) }),
);

const handleCreate: RouteHandlerFn = (request) =>
  withAuth(request, SITE_API, (_session, body) =>
    withValidated(toPageWrite(body, null), async (input) => {
      // A new page is always a root page: createSitePage appends its root
      // order inside the INSERT. The slug condition inside it refuses a slug
      // a listing, group, or page already owns.
      const created = await createSitePage(input);
      if (!created.ok) {
        return apiErrorResponse(t("site.pages.error.slug_taken"));
      }
      await logActivity(`${ENTRY.label} '${created.value.name}' created`);
      return jsonResponse(
        { [RESPONSE_KEY]: toRow(created.value, await parentsNow()) },
        201,
      );
    }),
  );

/** What each failed update answers: the write's own not-found, or the form's
 *  taken-slug refusal. */
const updateRefusal: Record<"notFound" | "slugTaken", () => Response> = {
  notFound: pageNotFound,
  slugTaken: () => apiErrorResponse(t("site.pages.error.slug_taken")),
};

/** The tx step a planned parent move runs inside the update's transaction:
 *  false is the lost race a concurrent move leaves behind. */
type ParentChange = (tx: TxScope) => Promise<boolean>;

/** What one update's transaction answers: the written row, the write's own
 *  fault, or the parent move's conflict message. */
type UpdateTxOutcome =
  | { conflict: string }
  | { error: "notFound" | "slugTaken" }
  | { row: SitePage };

/** The row write and the parent edge commit in one transaction. The update's
 *  own refusals (a taken slug, a row that vanished) write nothing, so they
 *  return cleanly. A parent move the page is no longer eligible for throws,
 *  and the throw rolls the whole transaction back. */
const updateInTransaction = async (
  tx: TxScope,
  page: SitePage,
  input: SitePageWriteInput,
  parentChange: ParentChange | null,
): Promise<UpdateTxOutcome> => {
  const result = await updateSitePage(page.id, input, tx);
  if (!result.ok) return { error: result.error };
  if (parentChange !== null) {
    if (!(await parentChange(tx))) {
      // The step re-checks eligibility inside this transaction. A false
      // answer is the lost race a concurrent move leaves behind.
      throw new TransactionValidationError(t("site.pages.error.ineligible"));
    }
  }
  return { row: result.value };
};

/** A refused parent move becomes the form's own message. Anything else
 *  rethrows. */
const conflictOrRethrow = (error: unknown): { conflict: string } => ({
  conflict: transactionValidationMessageOrRethrow(error),
});

/** The update's transactional half: the row write and the parent edge commit
 *  together, and the update's own refusals answer as refusals. */
export const writeUpdate = async (
  page: SitePage,
  input: SitePageWriteInput,
  parentChange: ParentChange | null,
): Promise<{ refusal: Response } | { row: SitePage }> => {
  const outcome = await withTransaction((tx) =>
    updateInTransaction(tx, page, input, parentChange),
  ).catch(conflictOrRethrow);
  if ("conflict" in outcome) {
    return { refusal: apiErrorResponse(outcome.conflict) };
  }
  if ("error" in outcome) {
    return { refusal: updateRefusal[outcome.error]() };
  }
  return outcome;
};

const handleUpdate: RouteHandlerFn = withPage(async (page, body) =>
  withValidated(toPageWrite(body, page), async (input) => {
    let parentChange: ParentChange | null = null;
    if (body.parent !== undefined) {
      const plan = await planParentChange(page, body.parent);
      if (!plan.ok) return apiErrorResponse(plan.error);
      parentChange = plan.value;
    }
    const outcome = await writeUpdate(page, input, parentChange);
    if ("refusal" in outcome) return outcome.refusal;
    await logActivity(`${ENTRY.label} '${outcome.row.name}' updated`);
    return jsonResponse({
      [RESPONSE_KEY]: toRow(outcome.row, await parentsNow()),
    });
  }),
);

const handleDelete: RouteHandlerFn = withPage(async (page, body) => {
  const error = verifyIdentifierOrJsonError(
    page.name,
    body.confirm_identifier,
    `${ENTRY.label} name`,
  );
  if (error) return apiErrorResponse(error);
  // The delete clears the page's tree edges with the row, so its children
  // become top-level pages the same way the form's delete leaves them.
  await deleteSitePageWithEdges(page.id);
  await logActivity(`${ENTRY.label} '${page.name}' deleted`);
  return jsonResponse({ status: "ok" });
});

// ─── Fixed pages (home, contact, terms) ────────────────────────

/** The three fixed pages: not site_pages rows, but the settings-backed public
 *  pages. Each names the setting that holds its content and the writer that
 *  changes it. Only the content can change. */
const FIXED_PAGES = {
  contact: {
    content: () => settings.contactPageText,
    save: (content: string) => settings.update.contactPageText(content),
  },
  home: {
    content: () => settings.homepageText,
    save: (content: string) => settings.update.homepageText(content),
  },
  terms: {
    content: () => settings.terms,
    save: (content: string) => settings.update.terms(content),
  },
} as const satisfies Record<
  string,
  { content: () => string; save: (content: string) => Promise<void> }
>;

type FixedPageName = keyof typeof FIXED_PAGES;

/** The fixed page as the API answers with it: only its name and its
 *  content. A fixed page has no id, slug, parent, or hidden flag. */
const fixedPageResponse = (name: FixedPageName, content: string): Response =>
  jsonResponse({ [RESPONSE_KEY]: { content, name } });

/** A fixed-page route's body handler: the parsed JSON body in, the response
 *  out. */
type FixedPageBodyHandler = (
  body: Record<string, unknown>,
) => Promise<Response>;

/** A fixed-page route: authenticate the request under SITE_API, then run
 *  `handle` with the parsed JSON body. The fixed-page handlers share the
 *  auth and body wiring. */
const fixedPageRoute =
  (handle: FixedPageBodyHandler): RouteHandlerFn =>
  (request) =>
    withAuth(request, SITE_API, (_session, body) => handle(body));

/** GET /api/admin/site-pages/:name — read one fixed page. */
const handleFixedGet = (name: FixedPageName): RouteHandlerFn =>
  fixedPageRoute(async () =>
    fixedPageResponse(name, FIXED_PAGES[name].content()),
  );

/** PUT /api/admin/site-pages/:name — update one fixed page's content. The
 *  shared content rule refuses a field the page cannot carry, and an
 *  unusable content value. The settings writer stores the text and bumps
 *  the settings version, so the public page and the sitemap reload. */
const handleFixedUpdate = (name: FixedPageName): RouteHandlerFn =>
  fixedPageRoute(async (body) => {
    const content = toFixedPageContent(body, FIXED_PAGES[name].content());
    if (!content.ok) return apiErrorResponse(content.error);
    await FIXED_PAGES[name].save(content.value);
    await logActivity(`${ENTRY.label} '${name}' updated`);
    return fixedPageResponse(name, content.value);
  });

/** POST and DELETE on a fixed page answer a refusal. The admin form has
 *  no create or delete for home, contact, or terms, so the JSON API
 *  refuses them the same way. */
const handleFixedRefusal = (verb: "created" | "deleted"): RouteHandlerFn =>
  fixedPageRoute(async () => apiErrorResponse(`fixed pages cannot be ${verb}`));

/** The four routes one fixed page answers to, keyed the way the resource
 *  table declares them. The literal name segment beats the content pages'
 *  `:pageId` route (which only matches digits). */
const FIXED_PAGE_NAMES = ["contact", "home", "terms"] as const;

const fixedPageHandlers = Object.fromEntries(
  FIXED_PAGE_NAMES.flatMap((name) => [
    [`${name}-delete`, handleFixedRefusal("deleted")],
    [`${name}-get`, handleFixedGet(name)],
    [`${name}-post`, handleFixedRefusal("created")],
    [`${name}-put`, handleFixedUpdate(name)],
  ]),
) as NonNullable<CrudApiHandlers<typeof ENTRY>["customHandlers"]>;

// ─── Routes ─────────────────────────────────────────────────────

export const sitePageApiRoutes = recordApi<
  typeof ENTRY,
  RecordShapeOf<SitePage, SitePageWriteInput, SitePage, never, SitePageNavRow>
>(
  { ...sitePageRecord, getAll: allPages },
  {
    customHandlers: fixedPageHandlers,
    overrides: apiHandlerSet(
      handleCreate,
      handleDelete,
      handleGet,
      handleList,
      handleUpdate,
    ),
    // The page body mapper is one function for both doors: its `existing`
    // argument is null on a create. The handlers above call it directly, so the
    // record's generated write path reads the same declaration.
    toCreateInput: toPageWrite,
    toUpdateInput: toPageWrite,
  },
);
