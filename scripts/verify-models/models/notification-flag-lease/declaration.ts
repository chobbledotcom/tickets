import type { ModelDeclaration } from "#scripts/verify-models/spec.ts";
import { PENDING_NOTIFICATION } from "#shared/attendees/notification-flags.ts";

/* jscpd:ignore-start -- static data, not code */
const flags = [
  [PENDING_NOTIFICATION.none, "clear (0)"],
  [PENDING_NOTIFICATION.online, "online (1, red)"],
  [PENDING_NOTIFICATION.admin, "admin (2, orange)"],
] as const;

const leases = [
  ["none", "unclaimed"],
  ["w1", "with the first recovery"],
  ["w2", "with the second recovery"],
  ["sent", "sent"],
] as const;

export const notificationFlagLeaseDeclaration = {
  compiler: "finite",
  context: [
    "scripts/verify-models/models/notification-flag-lease/language.ts",
    "scripts/verify-models/models/notification-flag-lease/model.ts",
    "scripts/verify-models/fixtures/db.ts",
    "src/shared/attendees/notification-flags.ts",
    "src/shared/db/attendees/notification-flags.ts",
  ],
  controls: [
    [
      "a claim without capture",
      "step",
      "corruptClaimWithoutCaptureData",
      [[{ email: 2 }, { email: 0, emailLease: "none" }]],
    ],
    [
      "an invented restore colour",
      "step",
      "corruptRestoreColourData",
      [[{ email: 0 }, { email: 1, emailLease: "none" }]],
    ],
  ],
  data: "modelData",
  module: "NotificationFlagLease",
  trace: {
    email: ["Stored email flag", flags],
    emailLease: ["Email lease", leases],
    webhooks: ["Stored webhook flag", flags],
    webhooksLease: ["Webhook lease", leases],
  },
} as const satisfies ModelDeclaration<
  "modelData" | "corruptClaimWithoutCaptureData" | "corruptRestoreColourData"
>;
/* jscpd:ignore-end */
