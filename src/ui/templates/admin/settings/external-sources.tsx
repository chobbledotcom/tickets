// effects: pure
/**
 * The owner's read-only view of the external sources directory: every source,
 * the pattern it stores, and every link it holds.
 */

import type { ExternalLinkMatch } from "#db/external-sources/queries.ts";
/* jscpd:ignore-start */
import type {
  ExternalSource,
  ExternalSourceLink,
} from "#db/external-sources/types.ts";
import { externalLinkUrl } from "#db/external-sources/url.ts";
import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import {
  adminDestinationAllowed,
  adminRecordPath,
} from "#shared/admin-surface.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { dataPageRenderer } from "#templates/admin/admin-page-spec.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
/* jscpd:ignore-end */

/** One source and the links it holds, as the page shows them. */
export type ExternalSourceEntry = {
  links: readonly ExternalSourceLink[];
  source: ExternalSource;
};

type ExternalRecordTarget = {
  readonly destination: AdminDestinationId;
  readonly label: string;
};

/** The site's word and admin route for each kind of record a link can name. */
/* jscpd:ignore-start -- static data, not code */
const RECORD_TARGETS: Record<
  ExternalSourceLink["linkType"],
  ExternalRecordTarget
> = {
  attendee: { destination: "attendee", label: "Customer" },
  group: { destination: "group", label: "Group" },
  listing: { destination: "listing", label: "Listing" },
  review: { destination: "reviewEdit", label: "Review" },
};
/* jscpd:ignore-end */

const recordLink = (
  { link }: ExternalLinkMatch,
  surface: AdminSurfaceContext,
): Child => {
  const { destination, label } = RECORD_TARGETS[link.linkType];
  const text = `${label} ${link.linkId}`;
  return adminDestinationAllowed(destination, surface) ? (
    <a href={adminRecordPath(destination, link.linkId)}>{text}</a>
  ) : (
    text
  );
};

/** The address the source's pattern gives this link, or the site's word for a
 *  record the other system has not named yet. */
const addressCell = ({ link, source }: ExternalLinkMatch): Child => {
  const url = externalLinkUrl(source.urlPattern, link.externalId);
  return url === null ? (
    t("features.external_sources.not_named")
  ) : (
    <a href={url}>{url}</a>
  );
};

const linkColumns: TableColumn<ExternalLinkMatch, AdminSurfaceContext>[] = [
  translatedTableColumn("features.external_sources.record", recordLink),
  translatedTableColumn(
    "features.external_sources.external_id",
    ({ link }) => link.externalId ?? t("features.external_sources.not_named"),
  ),
  translatedTableColumn("features.external_sources.address", addressCell),
  translatedTableColumn(
    "features.external_sources.created",
    ({ link }) => link.created,
  ),
];

const linkTable = defineTable(linkColumns);

/** One source: what it stores, and the rows that name it. */
const sourceSection = (
  { links, source }: ExternalSourceEntry,
  surface: AdminSurfaceContext,
): Child => (
  <section>
    <h2>{source.name}</h2>
    <p>
      <strong>{t("features.external_sources.url_pattern")}</strong>{" "}
      <code>{source.urlPattern}</code>
    </p>
    <p>
      <strong>{t("features.external_sources.created")}</strong> {source.created}
    </p>
    {links.length === 0 ? (
      <p>{t("features.external_sources.no_links")}</p>
    ) : (
      renderTable(
        linkTable,
        links.map((link) => ({ link, source })),
        { context: surface },
      )
    )}
  </section>
);

export const adminExternalSourcesPage = dataPageRenderer(
  "externalSources",
  "features.external_sources.name",
  (entries: readonly ExternalSourceEntry[], _session, surface) => (
    <div class="prose">
      {entries.length === 0 ? (
        <p>{t("features.external_sources.empty")}</p>
      ) : (
        entries.map((entry) => sourceSection(entry, surface))
      )}
    </div>
  ),
  true,
);
