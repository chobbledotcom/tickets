// effects: pure
/**
 * The owner's read-only view of the external sources directory: every source,
 * the pattern it stores, and every link it holds.
 */

import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import { currentSurfaceAllows } from "#shared/admin-surface/context.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import { adminRecordPath } from "#shared/admin-surface/index.ts";
import type { TableColumn } from "#shared/tables/column.ts";
import { defineTable } from "#shared/tables/definition.ts";
import { dataPageRenderer } from "#templates/admin/admin-page-spec.tsx";
import { renderTable } from "#templates/components/table.tsx";
import { translatedTableColumn } from "#templates/components/translated-table-column.ts";
import type { ExternalLinkMatch } from "./db.ts";
/* jscpd:ignore-start */
import type { ExternalSource, ExternalSourceLink } from "./types.ts";
import { externalLinkUrl } from "./url.ts";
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

/** The record a link names, opening its own admin page when the active surface allows it. */
const recordLink = (link: ExternalSourceLink): Child => {
  const { destination, label } = RECORD_TARGETS[link.linkType];
  const text = `${label} ${link.linkId}`;
  return currentSurfaceAllows(destination) ? (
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

const linkColumns: TableColumn<ExternalLinkMatch>[] = [
  translatedTableColumn("features.external_sources.record", ({ link }) =>
    recordLink(link),
  ),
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
const sourceSection = ({ links, source }: ExternalSourceEntry): Child => (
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
      )
    )}
  </section>
);

export const adminExternalSourcesPage = dataPageRenderer(
  "externalSources",
  "features.external_sources.name",
  (entries: readonly ExternalSourceEntry[]) => (
    <div class="prose">
      {entries.length === 0 ? (
        <p>{t("features.external_sources.empty")}</p>
      ) : (
        entries.map(sourceSection)
      )}
    </div>
  ),
  true,
);
