import type { GuideStory } from "#scripts/model-guides/types.ts";

/* jscpd:ignore-start -- static data, not code */
export const notificationFlagLease: GuideStory = {
  badOutcome:
    "A recovery loses a message or restores it with the wrong origin.",
  cast: [
    {
      meaning:
        "A stored message debt. Zero (clear) means no stored debt. One (online, red badge) means online checkout and two (admin, orange badge) means an admin added the attendee.",
      term: "flag",
    },
    {
      meaning:
        "A recovery holds the debt while the flag is clear. This is model memory, not a stored lock.",
      term: "lease",
    },
  ],
  claim:
    "One recovery can restore the email and keep the webhook. Another recovery can then take only the email.",
  limits: [
    "One attendee starts with an admin email and an online webhook. The model checks one positive colour per side, with two recovery labels.",
    "For this attendee, the database checks only that the flag is clear before a return. It does not check which recovery holds the lease.",
  ],
  module: "NotificationFlagLease",
  steps: [
    {
      code: [
        {
          detail: "declaration",
          path: "scripts/verify-models/models/notification-flag-lease/model.ts",
          symbol: "notificationMachine",
        },
      ],
      rules: [
        "Domain: Email and webhook debts",
        "Initially: Before the first recovery",
        "Init",
      ],
      title: "Start with both flags up",
      what: "The initial state gives each flag its own colour. The producer uses a separate test database and reads both columns after each operation.",
    },
    {
      code: [
        {
          path: "src/shared/db/attendees/notification-flags.ts",
          symbol: "claimOutstandingNotificationFlags",
        },
      ],
      rules: ["Action: Claim", "Fault: a claim without capture", "Next"],
      title: "Take the outstanding sides",
      what: "The transaction captures each positive flag and sets it to zero. The producer checks each capture and its colour before it builds the moves. Another claim finds no work on that side until a return. The first control drops the email after the capture checks.",
    },
    {
      code: [
        {
          path: "src/shared/db/attendees/notification-flags.ts",
          symbol: "restoreClaimedNotificationFlags",
        },
        {
          path: "src/shared/db/attendees/notification-flags.ts",
          symbol: "restorePendingFlagStatement",
        },
        {
          path: "src/shared/db/attendees/notification-flags.ts",
          symbol: "clearPendingFlagStatement",
        },
      ],
      rules: [
        "Action: Restore",
        "Action: Send",
        "Invariant: Keep each debt and its original colour until success",
        "Fault: an invented restore colour",
        "Safety",
      ],
      title: "Return a side or accept a send",
      what: "A return uses the colours that the claim captured. Only one holder of both sides can return them together. The second control changes the email colour before the write. An accepted recovery send ends its lease without another write. A normal send clears its own stored flag.",
    },
  ],
  title: "A failed recovery keeps the original notification flags",
};
/* jscpd:ignore-end */
