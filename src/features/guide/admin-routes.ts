import { defineAdminRoutes } from "#features/admin/route-tables.ts";

/**
 * Admin guide route
 */

import { settingsRead } from "#db/settings/read.ts";
import type { AuthSession } from "#features/auth/index.ts";
import { guardedDestinationRoutes } from "#features/http/route-gates.ts";
import { hostEmail } from "#shared/email/index.ts";
import { EMAIL_PROVIDER_LABELS } from "#shared/email/providers.ts";
import { adminFormattingHelpPage, adminGuidePage } from "./templates.tsx";

const renderAdminGuide = (session: AuthSession) => {
  const hostEmailConfig = hostEmail.getHostConfig();
  return adminGuidePage(session, {
    hostAppleWalletPassTypeId:
      settingsRead.appleWallet.hostConfig?.passTypeId ?? null,
    hostEmailFromAddress: hostEmailConfig?.fromAddress ?? null,
    hostEmailProvider: hostEmailConfig
      ? EMAIL_PROVIDER_LABELS[hostEmailConfig.provider]
      : null,
    hostGoogleWalletIssuerId:
      settingsRead.googleWallet.hostConfig?.issuerId ?? null,
  });
};

export const adminHandlers = defineAdminRoutes(
  guardedDestinationRoutes({
    /**
     * The markdown formatting help linked from markdown field hints. Content
     * roles, editors included, can open it. It shows only the editor-safe Text
     * Formatting section, never the full staff guide.
     */
    formatting: {
      get: ({ page }) => page((session) => adminFormattingHelpPage(session)),
    },
    guide: {
      get: ({ page }) => page(renderAdminGuide),
    },
  }),
);
