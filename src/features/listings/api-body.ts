/** JSON body → ListingInput conversion for the admin listing API routes.
 *  Extracted from `api.ts` so that route file stays focused. */

import { hmacHash } from "#crypto/hashing.ts";
import { listingGroups } from "#db/groups/table.ts";
import { getStoredListingWithCount } from "#db/listings/records.ts";
import {
  generateUniqueListingSlug,
  keepDailyListingDate,
} from "#shared/listings-actions.ts";
import type { Refusal } from "#shared/param-faults.ts";
import {
  ListingJoinIdsSchema,
  type UpdateListingBody,
} from "#shared/records/listing-body.ts";
import {
  LISTING_FIELDS,
  LISTING_WRITE_KEYS,
  type ListingInput,
} from "#shared/records/listing-fields.ts";
import { closedFieldsFor } from "#shared/records/write-access.ts";
import { parseApiBody } from "#shared/rest/crud-parsers.ts";
import { readBody } from "#shared/rest/field-reads.ts";
import { okResult, type Result } from "#shared/result.ts";
import {
  type AdminSession,
  type ListingWithCount,
  parseDayPrices,
} from "#types";

/** The listing fields as one JSON write reads them. */
type ApiFields = Partial<ListingInput>;

/** Read the listing fields and the join-table id arrays before building the
 * listing input. Each field's kind carries its value rule, so a hand-built
 * body cannot set max_attendees 0 or a negative min_quantity. A field that
 * the writer cannot set is refused, a link key included. Attribute assignment
 * is owner-only in the dashboard, and it needs the attributes feature. The
 * link key declares both rules. A write without the key keeps the writer's
 * normal listing access. An omitted id array
 * stays undefined: persistListingJoins skips the link write for it, so an
 * unrelated update never restores a stale set. `existing` is null on
 * create. */
const withParsedJoinIds = <Read extends ApiFields>(
  session: AdminSession | undefined,
  body: Record<string, unknown>,
  existing: ListingWithCount | null,
  build: (fields: Read) => Promise<Result<ListingInput, Refusal>>,
): Promise<Result<ListingInput, Refusal>> => {
  const fields = readBody(
    LISTING_FIELDS,
    body,
    existing,
    closedFieldsFor(LISTING_WRITE_KEYS, session?.adminLevel),
  );
  if (!fields.ok) return Promise.resolve(fields);
  const joinIds = parseApiBody(ListingJoinIdsSchema, body);
  if (!joinIds.ok) return Promise.resolve(joinIds);
  // The read keys each checked value by its input name.
  const read = fields.value as Read;
  return build({
    ...read,
    attributeOptionIds: joinIds.value.attribute_option_ids,
    categoryIds: joinIds.value.category_ids,
    dayPrices: parseDayPrices(read.dayPrices),
    groupIds: joinIds.value.group_ids,
  });
};

/** The answer both listing write mappers give. */
type ListingWriteResult = Promise<Result<ListingInput, Refusal>>;

/** A create read holds each required field. */
type CreateRead = ApiFields & { maxAttendees: number; name: string };

/** Convert JSON body to ListingInput for create (auto-generates slug) */
export const bodyToCreateInput = (
  body: Record<string, unknown>,
  _existing: null = null,
  session?: AdminSession,
): ListingWriteResult =>
  withParsedJoinIds<CreateRead>(session, body, null, async (fields) => {
    const { slug, slugIndex } = await generateUniqueListingSlug();
    return okResult({
      ...fields,
      maxPrice: fields.maxPrice ?? 0,
      slug,
      slugIndex,
    });
  });

/** An update read keeps the stored value of each field the body leaves out. */
type StoredRead = ApiFields & {
  date: string;
  maxAttendees: number;
  maxPrice: number;
  name: string;
};

/** Convert JSON body to ListingInput for update (merges with existing) */
export const bodyToUpdateInput = async (
  body: Record<string, unknown> & Pick<UpdateListingBody, "slug">,
  resolved: ListingWithCount,
  session?: AdminSession,
): ListingWriteResult => {
  const stored = await getStoredListingWithCount(resolved.id);
  const existing = stored === null ? resolved : stored;

  return withParsedJoinIds<StoredRead>(
    session,
    body,
    existing,
    async (fields) => {
      const { slug = existing.slug } = body;
      const input: ListingInput = {
        ...fields,
        slug,
        slugIndex: await hmacHash(slug),
        // The validators judge the membership as it will stand after the write:
        // the submitted set, or the stored set when the body omits group_ids.
        wouldBeGroupIds:
          fields.groupIds ?? (await listingGroups.getIds(existing.id)),
      };
      return okResult({
        ...input,
        // The field read keeps the stored date when the body has none, and reads
        // a null date as empty. A daily listing's date must survive an
        // empty-date update, so the owner can switch the type back to standard
        // and get it back. The type itself can flip in this same update.
        date: keepDailyListingDate(fields.date, existing, input.listingType),
      });
    },
  );
};
