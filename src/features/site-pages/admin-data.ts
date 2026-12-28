/**
 * Read-model builders for Site → Pages: the page forest loader, the list-page
 * model, and the edit/items model (a page's resolved contents plus the
 * add-item picker options). Shared by the route handlers (site-pages.ts) and
 * the tabbed entity page (site-pages-page.ts), so both build the same data.
 */

import { combinePageParts, readPage } from "#db/fill-together.ts";
import { nonStandaloneChildIdsPart } from "#db/listing-parents.ts";
import {
  type ListingOfferFlags,
  listingAndGroupParts,
  listingPickerNamesPart,
} from "#db/listings/catalog.ts";
import { fieldById, requiredMapValue } from "#fp";
import { t } from "#i18n";
import type { SelectOption } from "#shared/forms/rendering.tsx";
import { isQualifyingTierListing } from "#shared/renewal-tier.ts";
import type { SitePage, SitePageItemType } from "#types";
import type { EditModel, ListModel, ResolvedItem } from "./admin-templates.tsx";
import { eligibleChildPages } from "./core.ts";
import { sitePagesNavPart } from "./db.ts";
import { allPageItemsPart } from "./items-db.ts";
import { loadPageForest } from "./load.ts";
import { sitePageItemTargets, targetOfPageItem } from "./target.ts";

/** Can this listing be placed on a page? Active (its public page must not
 * 404), not a renewal tier, and not a child listing. A renewal tier needs a
 * site token the normal ticket flow never supplies
 * ({@link isQualifyingTierListing}). A booking can never start from a child
 * (`childIds`), so its `/ticket` page 404s too. */
export const offerableListing = (
  id: number,
  row: ListingOfferFlags,
  childIds: ReadonlySet<number>,
): boolean => row.active && !isQualifyingTierListing(row) && !childIds.has(id);

/** The list shows root pages in order and nested pages beside their parent. */
export const loadPageList = async (): Promise<ListModel> => {
  await readPage({ items: allPageItemsPart(), pages: sitePagesNavPart() });
  const { forest, navRows } = await loadPageForest();
  const roots = forest.rootIds.map((id) => requiredMapValue(forest.byId, id));
  const nested = navRows
    .filter((p) => forest.parentByChild.has(p.id))
    .map((p) => ({
      page: p,
      // parentByChild only maps children whose parent is a real page in byId.
      parentName: requiredMapValue(
        forest.byId,
        requiredMapValue(forest.parentByChild, p.id),
      ).name,
    }));
  return { nested, roots };
};

/** Resolve a page's items to display rows + the add-item picker options. */
export const buildEditModelPart = (pageId: number) =>
  combinePageParts(
    {
      ...listingAndGroupParts(listingPickerNamesPart()),
      childIds: nonStandaloneChildIdsPart("all"),
      forest: combinePageParts(
        { items: allPageItemsPart(), pages: sitePagesNavPart() },
        loadPageForest,
      ),
    },
    ({
      childIds,
      forest: { forest, items: allItems, navRows },
      groups: groupNames,
      listings: listingNames,
    }) => {
      const pageItems = allItems.filter((i) => i.pageId === pageId);
      const pageById = fieldById("name")(navRows);
      const label = (type: SitePageItemType, id: number): string => {
        const lookup: Record<SitePageItemType, string | undefined> = {
          group: groupNames.get(id),
          listing: listingNames.get(id)?.name,
          page: pageById.get(id),
        };
        return lookup[type] ?? t("site.pages.item_missing");
      };
      const items: ResolvedItem[] = pageItems.map((i) => ({
        id: i.itemId,
        label: label(i.itemType, i.itemId),
        type: i.itemType,
      }));
      const opt = (id: number, name: string): SelectOption => ({
        label: name,
        value: String(id),
      });
      // A leaf can sit on a page only once (unique (page_id, item_type, item_id)),
      // so the pickers drop targets already present.
      const present = new Set(
        pageItems.map((i) => sitePageItemTargets.key(targetOfPageItem(i))),
      );
      const options = (
        names: Map<number, string>,
        type: SitePageItemType,
      ): SelectOption[] =>
        [...names]
          .filter(
            ([id]) =>
              !present.has(
                sitePageItemTargets.key(sitePageItemTargets.of(type)(id)),
              ),
          )
          .map(([id, name]) => opt(id, name));
      // The listing picker offers only OFFERABLE listings. Active, because an
      // inactive listing's public page 404s. Not a renewal tier: a tier bought
      // through a normal public link takes payment without extending the site.
      // Not a non-standalone child: its public page 404s by construction. A
      // `bookable_alone` child keeps its page, so it stays offerable. Labels
      // above still read the full map.
      const activeListingNames = new Map(
        [...listingNames]
          .filter(([id, l]) => offerableListing(id, l, childIds))
          .map(([id, l]) => [id, l.name]),
      );
      return (page: SitePage): EditModel => ({
        groupOptions: options(groupNames, "group"),
        items,
        listingOptions: options(activeListingNames, "listing"),
        page,
        pageOptions: eligibleChildPages(forest, page.id).map((p) =>
          opt(p.id, p.name),
        ),
      });
    },
  );
