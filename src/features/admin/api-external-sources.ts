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
import {
  createExternalSourceLink,
  deleteExternalSourceLink,
  getAllExternalSources,
  getExternalSourceLink,
  listExternalLinksForTarget,
  listExternalSourceLinks,
  lookupExternalLinks,
  requireExternalSourceLink,
  sourcesById,
  updateExternalSourceLink,
} from "#db/external-sources/queries.ts";
import {
  type ExternalLinkTarget,
  externalLinkTargets,
} from "#db/external-sources/target.ts";
import {
  type ExternalLinkFilter,
  type ExternalLinkKind,
  ExternalLinkKindSchema,
  type ExternalLinkWrite,
  type ExternalSource,
  type ExternalSourceLink,
} from "#db/external-sources/types.ts";
import { externalLinkUrl } from "#db/external-sources/url.ts";
import { settingsRead } from "#db/settings/read.ts";
import { requiredMapValue } from "#fp";
import { apiErrorResponse } from "#routes/api/cors.ts";
import { jsonResponse } from "#routes/response.ts";
import type { RouteHandlerFn } from "#routes/router.ts";
import { externalLinkReference } from "#shared/admin-api-external-sources.ts";
import { snakeCaseKeys } from "#shared/column-names.ts";
import {
  apiFaultText,
  oneOfRule,
  readParam,
  requiredSingle,
} from "#shared/param-faults.ts";
import { EXTERNAL_SOURCE_FIELDS } from "#shared/records/external-source-fields.ts";
import { externalSourceRecord } from "#shared/records/external-sources.ts";
import { recordChild } from "#shared/rest/child-surface.ts";
import type { ApiResult } from "#shared/rest/crud-api-types.ts";
import { answerParsed, withApiEntity } from "#shared/rest/crud-parsers.ts";
import { bodyMappers } from "#shared/rest/field-reads.ts";
import {
  jsonQueryRoute,
  jsonRoute,
  recordApi,
  recordJsonPolicy,
} from "#shared/rest/record-api.ts";
import { featureOffMessage } from "#shared/rest/resource-feature.ts";
import { errorResult, okResult, type Result } from "#shared/result.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { NonEmptyTextSchema } from "#shared/validation/string.ts";
import type { AdminSession } from "#types";

const LINK_TYPE_PARAM = requiredSingle(
  ExternalLinkKindSchema,
  oneOfRule(ExternalLinkKindSchema),
);
const LINK_ID_PARAM = requiredSingle(
  PositiveIntSchema,
  "must be a whole number of 1 or more",
);
const EXTERNAL_ID_PARAM = requiredSingle(NonEmptyTextSchema, "is required");

/** The one record a links read asks for. Both parts are required. */
const parseRecordSearch = (
  params: URLSearchParams,
): Result<ExternalLinkTarget> => {
  if (params.get("link_type") === null || params.get("link_id") === null) {
    return errorResult("link_type and link_id go together");
  }
  const linkType = readParam(params, "link_type", LINK_TYPE_PARAM);
  if (!linkType.ok) return errorResult(apiFaultText(linkType.error));
  const linkId = readParam(params, "link_id", LINK_ID_PARAM);
  if (!linkId.ok) return errorResult(apiFaultText(linkId.error));
  return okResult(externalLinkTargets.of(linkType.value)(linkId.value));
};

/** The filter a links read keeps: by external id, by the record a link points
 *  at, or no filter at all. */
const parseLinkFilter = (
  params: URLSearchParams,
): Result<ExternalLinkFilter> => {
  const externalId = params.get("external_id");
  if (externalId !== null) return okResult({ externalId, kind: "external" });
  if (params.get("link_type") === null && params.get("link_id") === null) {
    return okResult({ kind: "all" });
  }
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

/** Check role, External sources feature, and syntax for an inline external
 *  link on another resource's create body. */
export const parseAuthorizedExternalLink = (
  body: {
    readonly external_id?: unknown;
    readonly external_source_id?: unknown;
  },
  session: AdminSession | undefined,
  noun: string,
): ApiResult<{ externalId: string; sourceId: number } | undefined> => {
  if (body.external_id === undefined && body.external_source_id === undefined) {
    return okResult(undefined);
  }
  if (session?.adminLevel !== "owner") {
    return {
      error: `Only the owner can link a ${noun} to an external source.`,
      ok: false,
      status: 403,
    };
  }
  if (!settingsRead.features.externalSources) {
    return {
      error: featureOffMessage("externalSources"),
      ok: false,
      status: 403,
    };
  }
  return externalLinkReference(body);
};

const sourcePolicy = recordJsonPolicy(externalSourceRecord.list);

/** One source's links, oldest first. A query narrows them to one external id
 *  or to the links of one record. */
const handleLinkList: RouteHandlerFn = (request, { sourceId }) =>
  withApiEntity(
    request,
    externalSourceRecord.loadAfterWrite,
    sourceId as number,
    externalSourceRecord.api.label,
    (source) =>
      answerParsed(
        parseLinkFilter(new URL(request.url).searchParams),
        async (filter) => {
          const links = await listExternalSourceLinks(source.id, filter);
          return jsonResponse({
            links: links.map((link) => toLinkResponse(link, source.urlPattern)),
          });
        },
      ),
    sourcePolicy,
  );

/** Every source's links that name one record, with the source that holds
 *  each. This is the read an admin record page needs: one request answers
 *  "where else does this appear?", whatever the number of sources. */
const handleLinkSearch = jsonRoute(
  externalSourceRecord.list,
  (_session, _body, request) =>
    answerParsed(
      parseRecordSearch(new URL(request.url).searchParams),
      async (target) => {
        const [links, sources] = await Promise.all([
          listExternalLinksForTarget(target),
          getAllExternalSources(),
        ]);
        const byId = sourcesById(sources);
        return jsonResponse({
          links: links.map((link) =>
            toSourceLinkResponse(link, requiredMapValue(byId, link.sourceId)),
          ),
        });
      },
    ),
);

/** The record one external id names, in every source that holds it. The id is
 *  hashed once per source, so nothing is decrypted to find it. */
const handleLinkLookup = jsonQueryRoute(
  externalSourceRecord.list,
  "external_id",
  EXTERNAL_ID_PARAM,
  async (externalId) => {
    const matches = await lookupExternalLinks(externalId);
    return jsonResponse({
      links: matches.map(({ link, source }) =>
        toSourceLinkResponse(link, source),
      ),
    });
  },
);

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
  loadChild: (source, linkId) => getExternalSourceLink(source.id, linkId),
  remove: async (source, link) => {
    await deleteExternalSourceLink(link);
    await logLink("deleted from", link, source);
  },
  update: async (source, link, body) => {
    const updated = await updateExternalSourceLink(link, toLinkWrite(body));
    if (!updated.ok) {
      return apiErrorResponse(updated.error.message, updated.error.status);
    }
    const stored = await requireExternalSourceLink(source.id, link.id);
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
