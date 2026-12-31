// effects: pure
import * as v from "valibot";
import { t } from "#i18n";

const NoLinesFailureReasonSchema = v.literal("no_lines");
const SubscriptionLiveFailureReasonSchema = v.literal("subscription_live");
const AnswersHeldFailureReasonSchema = v.literal("answers_held");

/** Reasons an atomic attendee creation can reject a booking. */
export const AttendeeCreationFailureReasonSchema =
  v.literal("capacity_exceeded");
export type AttendeeCreationFailureReason = v.InferOutput<
  typeof AttendeeCreationFailureReasonSchema
>;

/** Reasons an atomic attendee edit can reject its desired booking lines. */
export const AttendeeUpdateFailureReasonSchema = v.union([
  AttendeeCreationFailureReasonSchema,
  NoLinesFailureReasonSchema,
  SubscriptionLiveFailureReasonSchema,
  AnswersHeldFailureReasonSchema,
  v.literal("booking_changed"),
]);
export type AttendeeUpdateFailureReason = v.InferOutput<
  typeof AttendeeUpdateFailureReasonSchema
>;

/** Every attendee write failure understood by the shared message formatter. */
export const AttendeeFailureReasonSchema = v.union([
  AttendeeCreationFailureReasonSchema,
  AttendeeUpdateFailureReasonSchema,
]);
export type AttendeeFailureReason = v.InferOutput<
  typeof AttendeeFailureReasonSchema
>;

type AttendeeFailureMessages = {
  fallback: string;
  generic: string;
  withName: (name: string) => string;
};

type FailureMessageBuilder = (
  messages: AttendeeFailureMessages,
  listingName: string,
) => string;

const capacityMessage: FailureMessageBuilder = (messages, listingName) =>
  listingName ? messages.withName(listingName) : messages.generic;
const fallbackMessage: FailureMessageBuilder = (messages) => messages.fallback;

const FAILURE_MESSAGE_BUILDERS: Record<
  AttendeeFailureReason,
  FailureMessageBuilder
> = {
  answers_held: fallbackMessage,
  booking_changed: () => t("error.booking_changed"),
  capacity_exceeded: capacityMessage,
  no_lines: fallbackMessage,
  subscription_live: () => t("error.subscription_live"),
};

export type AttendeeFailureFormatter = (
  reason: AttendeeFailureReason,
  listingName?: string,
) => string;

/** Build a surface-specific formatter over the exhaustive failure schema. */
export const attendeeFailureFormatter =
  (messages: AttendeeFailureMessages): AttendeeFailureFormatter =>
  (reason, listingName = "") =>
    FAILURE_MESSAGE_BUILDERS[reason](messages, listingName);

/** The item a refused order names: the first whose listing the failure says
 * is out of room, else the order's first item. It reads in the order the
 * customer sees them, the way the write met them. */
export const refusedOrderItem = <Item>(
  items: readonly Item[],
  listingIdOf: (item: Item) => number,
  unfitListingIds: readonly number[],
): Item => {
  const unfit = new Set(unfitListingIds);
  const named = items.find((item) => unfit.has(listingIdOf(item))) ?? items[0];
  if (named === undefined) {
    throw new Error("A refused order carries no items to name");
  }
  return named;
};
