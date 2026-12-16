// effects: pure
export interface ListingVisibility {
  active: boolean;
  hidden: boolean;
}

/** A listing that can be named and linked from public discovery surfaces. */
export const isPublicListing = (listing: ListingVisibility): boolean =>
  listing.active && !listing.hidden;

/** Whether a listing can start a standalone booking (neither a non-standalone
 *  child nor a parent whose required children are sold out). */
export const isStandaloneBookable =
  (
    nonStandaloneChildIds: ReadonlySet<number>,
    soldOutParentIds: ReadonlySet<number>,
  ) =>
  (listing: { id: number }): boolean =>
    !nonStandaloneChildIds.has(listing.id) && !soldOutParentIds.has(listing.id);
