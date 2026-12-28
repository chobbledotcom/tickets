/**
 * Admin JSON API for the external sources directory.
 *
 * A source is a place records are also kept. A link points one attendee,
 * listing, or group at its id there. The source name, its URL pattern, and
 * every external id are sealed with the owner key, so only an admin session
 * reads them.
 *
 * The resource belongs to the External sources feature, so the shared gate
 * refuses every route while that feature is off.
 */

import { logActivity } from "#db/activity-log.ts";
import { readPage, readWhenPresent } from "#db/fill-together.ts";
import { runWithPrimaryReads } from "#db/primary-reads.ts";
import { records } from "#db/record-table.ts";
import { apiErrorResponse } from "#features/api/cors.ts";
import { withAuth } from "#features/auth.ts";
import { jsonResponse } from "#features/response.ts";
import type { RouteHandlerFn } from "#features/router.ts";
import { requiredMapValue } from "#fp";
import { snakeCaseKeys } from "#shared/column-names.ts";
import {
  apiFaultText,
  oneOfRule,
  readParam,
  readParams,
  requiredSingle,
} from "#shared/param-faults.ts";
import { recordChild } from "#shared/rest/child-surface.ts";
import { answerParsed, withApiEntity } from "#shared/rest/crud-parsers.ts";
import { bodyMappers } from "#shared/rest/field-reads.ts";
import { recordApi, recordJsonPolicy } from "#shared/rest/record-api.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { NonEmptyTextSchema } from "#shared/validation/string.ts";
import { EXTERNAL_SOURCE_FIELDS } from "./fields.ts";
import {
  allExternalSourcesPart,
  createExternalSourceLink,
  deleteExternalSourceLink,
  externalLinksForTargetPart,
  externalSourceLinksPart,
  getExternalSourceLinkOrNull,
  lookupExternalLinks,
  sourcesById,
  updateExternalSourceLink,
} from "./queries.ts";
import { externalSourceRecord } from "./record.ts";
import { type ExternalLinkTarget, externalLinkTargets } from "./target.ts";
import {
  type ExternalLinkFilter,
  type ExternalLinkKind,
  ExternalLinkKindSchema,
  type ExternalLinkWrite,
  type ExternalSource,
  type ExternalSourceLink,
} from "./types.ts";
import { externalLinkUrl } from "./url.ts";

const LINK_TYPE_PARAM = requiredSingle(
  ExternalLinkKindSchema,
  oneOfRule(ExternalLinkKindSchema),
);
const LINK_ID_PARAM = requiredSingle(
  PositiveIntSchema,
  "must be a whole number of 1 or more",
);
const EXTERNAL_ID_PARAM = requiredSingle(NonEmptyTextSchema, "is required");

const RECORD_SEARCH_PARAMS = {
  link_id: LINK_ID_PARAM,
  link_type: LINK_TYPE_PARAM,
};

const readExternalId = (params: URLSearchParams) =>
  readParam(params, "external_id", EXTERNAL_ID_PARAM);

/** The one record a links read asks for. Both parts are required. */
const parseRecordSearch = (
  params: URLSearchParams,
): Result<ExternalLinkTarget> => {
  if (params.get("link_type") === null || params.get("link_id") === null) {
    return errorResult("link_type and link_id go together");
  }
  const parsed = readParams(params, RECORD_SEARCH_PARAMS);
  return parsed.ok
    ? okResult(
        externalLinkTargets.of(parsed.value.link_type)(parsed.value.link_id),
      )
    : errorResult(apiFaultText(parsed.error));
};

/** The filter a links read keeps: by external id, by the record a link points
 *  at, or no filter at all. */
const parseLinkFilter = (
  params: URLSearchParams,
): Result<ExternalLinkFilter> => {
  const byRecord = params.has("link_type") || params.has("link_id");
  if (params.has("external_id")) {
    if (byRecord) {
      return errorResult("Use external_id or link_type and link_id, not both.");
    }
    const externalId = readExternalId(params);
    return externalId.ok
      ? okResult({ externalId: externalId.value, kind: "external" })
      : errorResult(apiFaultText(externalId.error));
  }
  if (!byRecord) return okResult({ kind: "all" });
  const target = parseRecordSearch(params);
  return target.ok
    ? okResult({
        kind: "target",
        linkId: target.value.id,
        linkType: target.value.kind,
      })
    : target;
};

/** One link as a response carries it, under its column names. Its sealed
 *  index stays in the database. The source's pattern fills its address. */
const toLinkResponse = (
  { externalIdIndex: _index, ...link }: ExternalSourceLink,
  pattern: string,
) =>
  snakeCaseKeys({
    ...link,
    url: externalLinkUrl(pattern, link.externalId),
  });

/** One link as a cross-source answer carries it: the row, the address the
 *  source's pattern gives it, and the source's name. */
const toSourceLinkResponse = (
  link: ExternalSourceLink,
  source: ExternalSource,
) => ({
  ...toLinkResponse(link, source.urlPattern),
  source_name: source.name,
});

/** Convert one validated link body into the database write shape. */
const toLinkWrite = (body: {
  readonly external_id?: string | null | undefined;
  readonly link_id: number;
  readonly link_type: ExternalLinkKind;
}): ExternalLinkWrite => ({
  externalId: body.external_id === undefined ? null : body.external_id,
  linkId: body.link_id,
  linkType: body.link_type,
});

/** The text an admin types to confirm one link's delete: its external id, or
 *  the record it names before the other system named it. */
const linkConfirmText = (link: ExternalSourceLink): string =>
  link.externalId ?? `${link.linkType} ${link.linkId}`;

/** The activity line one link write records, naming the reference and the
 *  source it belongs to. */
export const logLinkActivity = (
  action: string,
  reference: string,
  source: ExternalSource,
): Promise<unknown> =>
  logActivity(`External link '${reference}' ${action} '${source.name}'`);

/** The activity line one link write records. A link with no external id yet
 *  names the record instead. */
const logLink = (
  action: string,
  link: ExternalSourceLink,
  source: ExternalSource,
): Promise<unknown> => logLinkActivity(action, linkConfirmText(link), source);

const sourcePolicy = recordJsonPolicy(externalSourceRecord.list);

/** One read the owner's tools ask for, addressed by the query string. */
const ownerRead =
  (run: (params: URLSearchParams) => Promise<Response>): RouteHandlerFn =>
  (request) =>
    withAuth(request, sourcePolicy, () =>
      run(new URL(request.url).searchParams),
    );

/** One source's links, oldest first. A query narrows them to one external id
 *  or to the links of one record. */
const handleLinkList: RouteHandlerFn = (request, { sourceId }) => {
  const id = sourceId as number;
  const parsed = parseLinkFilter(new URL(request.url).searchParams);
  if (!parsed.ok) {
    return withApiEntity(
      request,
      externalSourceRecord.loadAfterWrite,
      id,
      externalSourceRecord.api.label,
      () => Promise.resolve(apiErrorResponse(parsed.error)),
      sourcePolicy,
    );
  }
  return withAuth(request, sourcePolicy, async () => {
    const loaded = await runWithPrimaryReads(async () =>
      readWhenPresent(records.external_sources.onePrimaryPart(id), {
        links: await externalSourceLinksPart(id, parsed.value),
      }),
    );
    if (loaded === null) {
      return apiErrorResponse(
        `${externalSourceRecord.api.label} not found`,
        404,
      );
    }
    return jsonResponse({
      links: loaded.links.map((link) =>
        toLinkResponse(link, loaded.primary.urlPattern),
      ),
    });
  });
};

/** Every source's links that name one record, with the source that holds
 *  each. This is the read an admin record page needs: one request answers
 *  "where else does this appear?", whatever the number of sources. */
const handleLinkSearch = ownerRead((params) =>
  answerParsed(parseRecordSearch(params), async (target) => {
    const { links, sources } = await readPage({
      links: externalLinksForTargetPart(target),
      sources: allExternalSourcesPart(),
    });
    const byId = sourcesById(sources);
    return jsonResponse({
      links: links.map((link) =>
        toSourceLinkResponse(link, requiredMapValue(byId, link.sourceId)),
      ),
    });
  }),
);

/** The record one external id names, in every source that holds it. The id is
 *  hashed once per source, so nothing is decrypted to find it. */
const handleLinkLookup = ownerRead(async (params) => {
  const externalId = readExternalId(params);
  if (!externalId.ok) return apiErrorResponse(apiFaultText(externalId.error));
  const matches = await lookupExternalLinks(externalId.value);
  return jsonResponse({
    links: matches.map(({ link, source }) =>
      toSourceLinkResponse(link, source),
    ),
  });
});

const linkChildHandlers = recordChild(externalSourceRecord, "links", {
  childLabel: "Link",
  confirmLabel: "Link reference",
  confirmText: linkConfirmText,
  create: async (source, body) => {
    const created = await createExternalSourceLink(
      source.id,
      toLinkWrite(body),
      body.exclusive_target ? source.name : undefined,
    );
    if (!created.ok) {
      return apiErrorResponse(created.error.message, created.error.status);
    }
    await logLink("added to", created.value, source);
    return jsonResponse(
      { link: toLinkResponse(created.value, source.urlPattern) },
      201,
    );
  },
  loadChild: (source, linkId) => getExternalSourceLinkOrNull(source.id, linkId),
  remove: async (source, link) => {
    await deleteExternalSourceLink(link);
    await logLink("deleted from", link, source);
  },
  update: async (source, link, body) => {
    const updated = await updateExternalSourceLink(link, toLinkWrite(body));
    if (!updated.ok) {
      return apiErrorResponse(updated.error.message, updated.error.status);
    }
    const stored = updated.value;
    if (stored === null) return apiErrorResponse("Link not found", 404);
    await logLink("updated in", stored, source);
    return jsonResponse({ link: toLinkResponse(stored, source.urlPattern) });
  },
});

export const externalSourceApiRoutes = recordApi(externalSourceRecord, {
  childHandlers: { links: linkChildHandlers },
  customHandlers: {
    linkLookup: handleLinkLookup,
    linkSearch: handleLinkSearch,
    links: handleLinkList,
  },
  ...bodyMappers(EXTERNAL_SOURCE_FIELDS),
});
