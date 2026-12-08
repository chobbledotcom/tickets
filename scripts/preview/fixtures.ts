/**
 * The first records that the preview seed creates. The record-label fixture
 * reads the same values, so the preview and the tests describe one shop.
 */

import type { CreateReviewBody } from "#shared/admin-api-reviews.ts";
import type { CreateGroupBody } from "#shared/records/group-body.ts";
import type { CreateListingBody } from "#shared/records/listing-body.ts";

export const PREVIEW_GROUP = {
  max_attendees: 10,
  name: "Summer Club",
} satisfies CreateGroupBody;

export const PREVIEW_LISTING = {
  listing_type: "standard",
  max_attendees: 5,
  name: "Big Show",
} satisfies CreateListingBody;

export const PREVIEW_REVIEW = {
  date: "2026-11-24",
  name: "Pat Reader",
  rating: 5,
  text: "A fine day.",
  url: "https://reviews.example/pat",
} satisfies Omit<CreateReviewBody, "items">;
