/**
 * Admin dashboard page template
 */

import type { ActiveListingStats } from "#db/attendee-types.ts";
import type { ServicingEventSummary } from "#db/attendees/servicing.ts";
import type { Holiday } from "#db/holidays.ts";
import { filter, joinStrings, map, pipe, unique } from "#fp";
import { t } from "#i18n";
import { Raw } from "#jsx/jsx-runtime.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type { AdminStaticDestinationId } from "#shared/admin-surface/ids.ts";
import {
  adminDestinationAllowed,
  adminPattern,
} from "#shared/admin-surface.ts";
import { groupAttendeeRows } from "#shared/attendee-table-rows.ts";
import {
  type AttributeFilterGroup,
  filterByAttributes,
  type SelectedAttributeFilters,
} from "#shared/attribute-filter.ts";
import { getEffectiveDomain } from "#shared/config.ts";
import { formatCurrency } from "#shared/currency.ts";
import {
  filterListingsByType,
  groupFilterOptions,
  type ListingFilter,
  listingCategory,
  typeFilterOptions,
} from "#shared/listing-filter.ts";
import {
  emptyGroupFilterView,
  type ListingGroupFilterView,
} from "#shared/listing-group-view.ts";
import { ORDERED_LISTS } from "#shared/ordered-lists.ts";
import type { ListingColumnKey } from "#shared/tables/configurable.ts";
import type { TableLayout } from "#shared/tables/layout.ts";
import { renderAdminPageSpec } from "#templates/admin/admin-page-spec.tsx";
import { AttendeeTableBlock } from "#templates/admin/attendee-table-block.tsx";
import {
  attributeFilterHref,
  csvExportHref,
  emptyAttributeFilterView,
  groupFilterHref,
  type ListingAttributeFilterView,
  type ListingLinkFilters,
  typeFilterHref,
} from "#templates/admin/listing-attribute-filters.ts";
import {
  ListingsTableBlock,
  listingTable,
  renderListingsTableSection,
} from "#templates/admin/listing-table.tsx";
import { upcomingServicingSection } from "#templates/admin/servicing-events.tsx";
import { HolidayTable } from "#templates/admin/settings/holidays.tsx";
import { WelcomeBanner } from "#templates/admin/welcome-banner.tsx";
import { ActionButton, type IconName } from "#templates/components/actions.tsx";
import {
  AttributeFilterBars,
  FilterBar,
} from "#templates/components/filter-bar.tsx";
import { openSection } from "#templates/components/open-section.tsx";
import type { AdminSession, DisplayAttendee, ListingWithCount } from "#types";

/** Keeps only the listings that are still active. */
const activeOnly = filter((e: ListingWithCount) => e.active);

/** The attribute bars for one page, linking through `attributeFilterHref` at
 *  `path` with the page's fixed filters. */
const attributeBars =
  (
    attributeFilters: readonly AttributeFilterGroup[],
    activeAttributeFilters: SelectedAttributeFilters,
  ) =>
  (
    path: string,
    fixed: Omit<ListingLinkFilters, "activeAttributes">,
  ): JSX.Element => (
    <AttributeFilterBars
      active={activeAttributeFilters}
      groups={attributeFilters}
      hrefFor={attributeFilterHref(path, {
        activeAttributes: activeAttributeFilters,
        ...fixed,
      })}
    />
  );

type QuickAction = {
  readonly destination: AdminStaticDestinationId;
  readonly icon: IconName;
  readonly labelKey: string;
};

const DASHBOARD_QUICK_ACTIONS: readonly QuickAction[] = [
  {
    destination: "listingNew",
    icon: "plus",
    labelKey: "admin.dashboard.add_listing",
  },
  {
    destination: "attendeeNew",
    icon: "user-plus",
    labelKey: "admin.listings.add_attendee",
  },
];

const DashboardQuickActions = ({
  surface,
}: {
  surface: AdminSurfaceContext;
}): JSX.Element | null => {
  const allowed = DASHBOARD_QUICK_ACTIONS.filter(({ destination }) =>
    adminDestinationAllowed(destination, surface),
  );
  if (allowed.length === 0) return null;
  return (
    <p class="actions">
      {allowed.map(({ destination, icon, labelKey }) => (
        <ActionButton href={adminPattern(destination)} icon={icon}>
          {t(labelKey)}
        </ActionButton>
      ))}
    </p>
  );
};

/** Checkbox item for multi-booking link builder */
const MultiBookingCheckbox = ({ e }: { e: ListingWithCount }): string =>
  String(
    <li>
      <label>
        <input
          data-fields={e.fields}
          data-multi-booking-slug={e.slug}
          type="checkbox"
        />
        {` ${e.name}`}
      </label>
    </li>,
  );

/** One read-only, click-to-select field in the multi-booking box: its label,
 * then an input the client script fills in. `marker` is the data attribute the
 * script queries. Only the URL field carries the site domain. */
const MultiBookingField = ({
  id,
  label,
  marker,
  domain,
}: {
  id: string;
  label: string;
  marker: string;
  domain?: string;
}): JSX.Element => (
  <>
    <label for={id}>{label}</label>
    <input
      data-domain={domain}
      {...{ [marker]: true }}
      data-select-on-click
      id={id}
      placeholder={t("admin.listings.select_two_or_more")}
      readonly
      type="text"
    />
  </>
);

/** Multi-booking link builder section. The caller excludes listings with no
 * standalone page, so every generated booking link works. */
const multiBookingSection = (
  selectableListings: ListingWithCount[],
): string => {
  const checkboxes = pipe(
    map((e: ListingWithCount) => MultiBookingCheckbox({ e })),
    joinStrings,
  )(selectableListings);

  return String(
    <details>
      <summary>{t("admin.listings.multi_booking_link")}</summary>
      <p>{t("admin.listings.multi_booking_desc")}</p>
      <ul class="multi-booking-list">
        <Raw html={checkboxes} />
      </ul>
      <MultiBookingField
        domain={getEffectiveDomain()}
        id="multi-booking-url"
        label={t("admin.listings.booking_link")}
        marker="data-multi-booking-url"
      />
      <MultiBookingField
        id="multi-booking-embed-script"
        label={t("common.embed_script")}
        marker="data-multi-booking-embed-script"
      />
      <MultiBookingField
        id="multi-booking-embed-iframe"
        label={t("common.embed_iframe")}
        marker="data-multi-booking-embed-iframe"
      />
    </details>,
  );
};

/** Active listing statistics section */
export const activeListingStatsSection = (stats: ActiveListingStats): string =>
  String(
    <details>
      <summary>{t("admin.dashboard.stats_heading")}</summary>
      <ul>
        <li>
          <strong>{t("admin.dashboard.income")}</strong>{" "}
          {formatCurrency(stats.income)}
        </li>
        <li>
          <strong>{t("admin.dashboard.tickets")}</strong> {stats.tickets}
        </li>
        <li>
          <strong>{t("admin.dashboard.attendees")}</strong> {stats.attendees}
        </li>
      </ul>
    </details>,
  );

/** Build the newest attendees section with a details/summary wrapper.
 * One row per attendee: `listings` arrives in display order, so each grouped
 * row's Listings cell follows the listings page ordering. */
const newestAttendeesSection = (
  attendees: DisplayAttendee[],
  listings: ListingWithCount[],
  surface: AdminSurfaceContext,
): string => {
  const tableRows = groupAttendeeRows(attendees, listings);

  if (tableRows.length === 0) return "";

  const count = tableRows.length;

  return openSection(
    t("admin.dashboard.newest_attendees", { count }),
    <AttendeeTableBlock
      options={{
        allowedDomain: getEffectiveDomain(),
        presorted: true,
        rows: tableRows,
        showCheckin: false,
        showDate: false,
        showListing: true,
        surface,
      }}
    />,
  );
};

/** Upcoming holidays section shown on the admin dashboard. */
const upcomingHolidaysSection = (
  holidays: Holiday[],
  surface: AdminSurfaceContext,
): string =>
  openSection(
    t("holidays.upcoming_heading"),
    <Raw
      html={HolidayTable({
        holidays,
        scrollClass: "dashboard-holidays-scroll",
        surface,
      })}
    />,
  );

/** The attendees still owed a notification send, shown when the count is above
 * zero. Links to the attendees browser, where each attendee's badges name what
 * never went out. */
export const pendingNotificationsSection = (count: number): string =>
  count === 0
    ? ""
    : String(
        <p class="prose">
          <a href="/admin/attendees">
            {t("admin.dashboard.pending_notifications", { count })}
          </a>
        </p>,
      );

/** Open the admin dashboard at `/admin/` under the Listings title. */
const renderDashboard = (
  body: (surface: AdminSurfaceContext) => JSX.Element,
  flash: { error?: string | undefined; success?: string | undefined },
  session: AdminSession,
): string =>
  renderAdminPageSpec({
    body,
    flash,
    guide: "dashboard",
    route: "home",
    session,
    title: t("terms.listings"),
  });

/**
 * Admin dashboard page
 */
export const adminDashboardPage = (
  listings: ListingWithCount[],
  session: AdminSession,
  imageError?: string,
  newestAttendees: DisplayAttendee[] = [],
  successMessage?: string,
  stats?: ActiveListingStats | null,
  listingColumnLayout?: TableLayout<ListingColumnKey>,
  activeType: ListingFilter = "all",
  upcomingHolidays: Holiday[] = [],
  upcomingServicingEvents: ServicingEventSummary[] = [],
  attributeFilterView: ListingAttributeFilterView = emptyAttributeFilterView(),
  showWelcome = false,
  pendingNotifications = 0,
): string => {
  const { columnKeys, filters } =
    listingColumnLayout ?? listingTable.layout.defaultLayout;

  // Type filter narrows the listing table only. The stats and newest-attendee
  // sections below stay based on the full set. Offer the bar
  // (same control as the public/attendee filters) only when more than one
  // listing type is present.
  const activeListings = activeOnly(listings);
  const categories = unique(listings.map(listingCategory));
  const { activeAttributeFilters, attributeFilters, attributesByListing } =
    attributeFilterView;
  const shownListings = filterByAttributes(
    activeAttributeFilters,
    attributesByListing,
  )(filterListingsByType(activeType)(activeListings));
  const filterHeader = (
    <>
      {categories.length > 1 && (
        <FilterBar
          label={t("common.filter.showing")}
          options={typeFilterOptions(
            activeType,
            categories,
            typeFilterHref("/admin/", {
              activeAttributes: activeAttributeFilters,
              groupId: null,
            }),
          )}
        />
      )}
      {attributeBars(attributeFilters, activeAttributeFilters)("/admin/", {
        groupId: null,
        type: activeType,
      })}
    </>
  );

  return renderDashboard(
    (surface) => (
      <>
        {showWelcome && !surface.isReadOnly && (
          <WelcomeBanner surface={surface} />
        )}

        <DashboardQuickActions surface={surface} />

        <ListingsTableBlock
          columnKeys={columnKeys}
          filters={filters}
          header={filterHeader}
          listings={shownListings}
        />

        {stats && <Raw html={activeListingStatsSection(stats)} />}

        <Raw html={pendingNotificationsSection(pendingNotifications)} />

        {upcomingHolidays.length > 0 && (
          <Raw html={upcomingHolidaysSection(upcomingHolidays, surface)} />
        )}

        {upcomingServicingEvents.length > 0 && (
          <Raw html={upcomingServicingSection(upcomingServicingEvents)} />
        )}

        <Raw
          html={newestAttendeesSection(newestAttendees, listings, surface)}
        />
      </>
    ),
    { error: imageError, success: successMessage },
    session,
  );
};

/** Admin listings index page with active and deactivated listings split. */
export const adminListingsPage = (
  listings: ListingWithCount[],
  session: AdminSession,
  listingColumnLayout?: TableLayout<ListingColumnKey>,
  attributeFilterView: ListingAttributeFilterView = emptyAttributeFilterView(),
  unbookableIds: ReadonlySet<number> = new Set(),
  groupFilter: ListingGroupFilterView = emptyGroupFilterView(),
): string => {
  // Editors see a money-free, edit-linked table in fixed order, ignoring any
  // saved column template. Editors get no CSV export because that route is
  // staff-only and exports ledger revenue.
  const isEditor = session.adminLevel === "editor";
  const layout = listingColumnLayout ?? listingTable.layout.defaultLayout;
  const tableOptions = isEditor
    ? ({ reorder: ORDERED_LISTS.listing.column(), table: "editor" } as const)
    : {
        columnKeys: layout.columnKeys,
        filters: layout.filters,
        reorder: ORDERED_LISTS.listing.column(),
        table: "staff" as const,
      };
  const activeListings = activeOnly(listings);
  const deactivatedListings = filter((e: ListingWithCount) => !e.active)(
    listings,
  );
  // The multi-booking builder offers only active listings with a standalone
  // page, and the attribute filters narrow the tables above, not the builder.
  const multiBookingListings = filter(
    (e: ListingWithCount) => !unbookableIds.has(e.id),
  )(activeListings);
  const { activeAttributeFilters, attributeFilters, attributesByListing } =
    attributeFilterView;
  const activeGroupId = groupFilter.activeGroupId;
  const filterByAttribute = filterByAttributes(
    activeAttributeFilters,
    attributesByListing,
  );
  const filterHeader = (
    <>
      {groupFilter.groups.length > 0 && (
        <FilterBar
          label={t("terms.group")}
          options={groupFilterOptions(
            activeGroupId,
            groupFilter.groups,
            groupFilterHref("/admin/listings", {
              activeAttributes: activeAttributeFilters,
              type: "all",
            }),
          )}
        />
      )}
      {attributeBars(attributeFilters, activeAttributeFilters)(
        "/admin/listings",
        { groupId: activeGroupId, type: "all" },
      )}
    </>
  );

  return renderAdminPageSpec({
    body: (
      <>
        <ListingsTableBlock
          {...tableOptions}
          csvExport={!isEditor}
          csvHref={csvExportHref({
            activeAttributes: activeAttributeFilters,
            groupId: activeGroupId,
            type: "all",
          })}
          header={filterHeader}
          listings={filterByAttribute(activeListings)}
        />

        {deactivatedListings.length > 0 && (
          <>
            <h2>{t("admin.dashboard.deactivated")}</h2>
            {renderListingsTableSection({
              ...tableOptions,
              emptyText: t("admin.dashboard.no_listings"),
              listings: filterByAttribute(deactivatedListings),
            })}
          </>
        )}

        {multiBookingListings.length >= 2 && (
          <Raw html={multiBookingSection(multiBookingListings)} />
        )}
      </>
    ),
    guide: "listings",
    route: "listings",
    session,
    title: t("terms.listings"),
  });
};
