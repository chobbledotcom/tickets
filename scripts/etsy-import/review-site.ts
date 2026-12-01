/** The site side of the Etsy review import. The reads and the review create
 *  use the same typed admin API client as the listing import. */

import * as v from "valibot";
import {
  type AdminApiTransport,
  adminApiList,
  adminApiWrite,
} from "#shared/admin-api-client.ts";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";
import type { CreateReviewBodySchema } from "#shared/admin-api-reviews.ts";

export type SiteReview = {
  readonly id: number;
  readonly url: string | null;
};

type ReviewBody = v.InferOutput<typeof CreateReviewBodySchema>;

const ListingGroupSchema = v.object({
  listings: v.array(
    v.object({
      group_ids: v.array(v.number()),
      id: v.number(),
    }),
  ),
});

/** The review import's site reads and writes. */
export const createReviewSiteGateway = (transport: AdminApiTransport) => ({
  createReview: async (body: ReviewBody): Promise<number> => {
    const created = await adminApiWrite(
      transport,
      ADMIN_API_RESOURCES.reviews,
      "create",
      undefined,
      body,
    );
    return created.review.id;
  },
  linkOptions: async () =>
    (await adminApiList(transport, ADMIN_API_RESOURCES["item-links"]))[
      "item-links"
    ],
  listingGroups: async (): Promise<ReadonlyMap<number, readonly number[]>> => {
    const listed = await adminApiList(transport, ADMIN_API_RESOURCES.listings);
    const parsed = v.safeParse(ListingGroupSchema, listed);
    if (!parsed.success) {
      throw new Error("The site's listing group answer is invalid.");
    }
    return new Map(
      parsed.output.listings.map((listing) => [listing.id, listing.group_ids]),
    );
  },
  listReviews: async (): Promise<SiteReview[]> => {
    const listed = await adminApiList(transport, ADMIN_API_RESOURCES.reviews);
    return listed.reviews.map((review) => ({
      id: review.id,
      url: review.url,
    }));
  },
});
