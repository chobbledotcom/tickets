import type { ModelGuide } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
export const notificationFlagLease: ModelGuide = {
  badOutcome:
    "A recovery loses a message or restores it with the wrong origin.",
  cast: [
    {
      meaning:
        "A stored message debt. Zero means no stored debt. One means online and two means an admin added the attendee.",
      term: "flag",
    },
    {
      meaning:
        "A worker holds the debt while the flag is zero. This is model memory, not a stored lock.",
      term: "lease",
    },
  ],
  claim:
    "One worker can restore the email and keep the webhook. Another worker can then take only the email.",
  limits: [
    "One attendee starts with an admin email and an online webhook. Two worker labels represent successive recoveries.",
    "The model assumes serial transactions, successful writes and truthful send results. It excludes forced sends, crashes and eventual delivery.",
  ],
  module: "NotificationFlagLease",
  safety:
    "Each debt keeps its original flag or belongs to a worker until a send succeeds.",
  steps: [
    {
      code: [
        {
          detail: "declaration",
          path: "scripts/verify-models/notification-flag-lease.ts",
          symbol: "notificationMachine",
        },
      ],
      rules: ["Init"],
      title: "Start with both flags up",
      what: "The TypeScript declaration gives each flag its own colour. The producer uses a separate test database and reads both columns after each operation.",
    },
    {
      code: [
        {
          path: "src/shared/db/attendees/notification-flags.ts",
          symbol: "claimOutstandingNotificationFlags",
        },
      ],
      rules: ["Next"],
      title: "Take the outstanding sides",
      what: "The transaction returns the captured sides and clears the stored flags. Another claim must not steal either lease. The first control drops the email from the result.",
    },
    {
      code: [
        {
          path: "src/shared/db/attendees/notification-flags.ts",
          symbol: "restoreClaimedNotificationFlags",
        },
        {
          path: "src/shared/db/attendees/notification-flags.ts",
          symbol: "clearPendingFlagStatement",
        },
      ],
      rules: ["Safety"],
      title: "Return a side or accept a send",
      what: "A worker can return its own sides together or separately. The second control restores the wrong colour through SQL. An accepted recovery retires its lease. A normal send clears its own stored flag.",
    },
  ],
  title: "A failed recovery keeps the original notification flags",
};
/* jscpd:ignore-end */
