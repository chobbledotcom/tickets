// effects: pure
/** Pure notification-flag values and email-badge rule for attendees. */

import type { Attendee } from "#types";

/** The stored value of a pending-notification flag. */
export type PendingNotificationFlag = 0 | 1 | 2;

/** The flag values and what each means on the admin badge. */
export const PENDING_NOTIFICATION = {
  /** A send is owed for a person an admin added by hand (orange badge). */
  admin: 2,
  /** No send is owed. */
  none: 0,
  /** A send is owed for a person who booked online (red badge). */
  online: 1,
} as const satisfies Record<string, PendingNotificationFlag>;

/** The sides a booking can owe, one flag each. */
export const PENDING_NOTIFICATION_SIDES = ["email", "webhooks"] as const;

/** Which flag a statement clears. */
export type PendingNotificationSide =
  (typeof PENDING_NOTIFICATION_SIDES)[number];

/**
 * The stored flag value one attendee's email badge shows, or null when no
 * badge shows. The badge needs the flag up and a booked listing that still
 * collects an email, which the read resolved into `email_owed`.
 */
export const emailBadgePendingOrNull = (
  attendee: Pick<Attendee, "email_owed" | "email_pending">,
): number | null =>
  attendee.email_owed === 1 && attendee.email_pending
    ? attendee.email_pending
    : null;
