/** Validated JSON body → ListingInput projection for the admin listing API.
 *  `recordApi` already verified closed fields and parsed the body through
 *  `CreateListingBodySchema` or `UpdateListingBodySchema`. */

import { hmacHash } from "#crypto/hashing.ts";
import { listingGroups } from "#db/groups/table.ts";
import { getStoredListingWithCount } from "#db/listings/records.ts";
import {
  generateUniqueListingSlug,
  keepDailyListingDate,
} from "#shared/listings-actions.ts";
import type {
  CreateListingBodySchema,
  UpdateListingBodySchema,
} from "#shared/records/listing-body.ts";
import {
  LISTING_FIELDS,
  type ListingInput,
} from "#shared/records/listing-fields.ts";
import type { WriteBody } from "#shared/rest/crud-api-types.ts";
import { projectBodyFields } from "#shared/rest/field-reads.ts";
import { okResult, type Result } from "#shared/result.ts";
import { type ListingWithCount, parseDayPrices } from "#types";

type ParsedCreateListingBody = WriteBody<typeof CreateListingBodySchema>;
type ParsedUpdateListingBody = WriteBody<typeof UpdateListingBodySchema>;

/** The listing fields as one JSON write projects them. */
type ApiFields = Partial<ListingInput>;

/** Project validated listing fields and join-id arrays into the camelCase
 *  listing input shape. An omitted id array stays undefined so
 *  `persistListingJoins` skips the link write and never restores a stale set. */
const projectListingFields = <Read extends ApiFields>(
  body: ParsedCreateListingBody | ParsedUpdateListingBody,
  existing: ListingWithCount | null,
): Read => {
  const projected = projectBodyFields(LISTING_FIELDS, body, existing) as Read;
  return {
    ...projected,
    attributeOptionIds: body.attribute_option_ids,
    categoryIds: body.category_ids,
    dayPrices: parseDayPrices(projected.dayPrices),
    groupIds: body.group_ids,
  };
};

/** The answer both listing write mappers give. */
type ListingWriteResult = Promise<Result<ListingInput>>;

/** A create projection holds each required field. */
type CreateRead = ApiFields & { maxAttendees: number; name: string };

/** Convert a validated create body to ListingInput (auto-generates slug). */
export const bodyToCreateInput = async (
  body: ParsedCreateListingBody,
): ListingWriteResult => {
  const fields = projectListingFields<CreateRead>(body, null);
  const { slug, slugIndex } = await generateUniqueListingSlug();
  return okResult({
    ...fields,
    maxPrice: fields.maxPrice ?? 0,
    slug,
    slugIndex,
  });
};

/** An update projection keeps the stored value of each omitted field. */
type StoredRead = ApiFields & {
  date: string;
  maxAttendees: number;
  maxPrice: number;
  name: string;
};

/** Convert a validated update body to ListingInput (merges with existing). */
export const bodyToUpdateInput = async (
  body: ParsedUpdateListingBody,
  resolved: ListingWithCount,
): ListingWriteResult => {
  const stored = await getStoredListingWithCount(resolved.id);
  const existing = stored === null ? resolved : stored;
  const fields = projectListingFields<StoredRead>(body, existing);
  const slug = body.slug ?? existing.slug;
  const slugIndex = await hmacHash(slug);

  const input: ListingInput = {
    ...fields,
    slug,
    slugIndex,
    // The validators judge the membership as it will stand after the write:
    // the submitted set, or the stored set when the body omits group_ids.
    wouldBeGroupIds:
      fields.groupIds ?? (await listingGroups.getIds(existing.id)),
  };
  return okResult({
    ...input,
    // The schema keeps the stored date when omitted and turns null into "".
    // A daily listing's date must survive an empty-date update so switching
    // back to standard restores it. The type itself can flip in this update.
    date: keepDailyListingDate(fields.date, existing, input.listingType),
  });
};
