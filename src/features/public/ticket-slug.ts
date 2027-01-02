/** Public `/ticket` paths resolve a slug to a listing or group. */

import { hmacHash } from "#crypto/hashing.ts";
import { readPage } from "#db/fill-together.ts";
import { groups } from "#db/groups.ts";
import { listingsBySlugIndexesPart } from "#db/listings/records.ts";
import type { Group, ListingWithCount } from "#types";

type TicketSlugTarget =
  | { kind: "listing"; listing: ListingWithCount }
  | { kind: "group"; group: Group };

/** Resolve one slug to the listing or group it names. A warm group row
 * answers first, then a listing, then a fresh group read. A listing row ends
 * the search even when its page later refuses the listing. */
const resolveTicketSlug = async (
  slug: string,
): Promise<TicketSlugTarget | null> => {
  const slugIndex = await hmacHash(slug);
  const cachedGroup = groups.peekByKey(slugIndex);
  if (cachedGroup) return { group: cachedGroup, kind: "group" };
  const { groupRows, listingRows } = await readPage({
    groupRows: groups.byKeysPart([slugIndex]),
    listingRows: listingsBySlugIndexesPart([slugIndex]),
  });
  const listing = listingRows[0] ?? null;
  if (listing) return { kind: "listing", listing };
  const group = groupRows[0] ?? null;
  return group ? { group, kind: "group" } : null;
};

export type TicketSlugHandlers = {
  group: (group: Group) => Response | Promise<Response>;
  listing: (listing: ListingWithCount) => Response | Promise<Response>;
  missing: () => Response | Promise<Response>;
};

/** Resolve a ticket slug and run the handler for the target it names. */
export const withTicketSlug = async (
  slug: string,
  handlers: TicketSlugHandlers,
): Promise<Response> => {
  const target = await resolveTicketSlug(slug);
  if (target === null) return handlers.missing();
  return target.kind === "group"
    ? handlers.group(target.group)
    : handlers.listing(target.listing);
};
