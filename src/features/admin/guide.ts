import { defineAdminRoutes } from "#routes/admin/route-tables.ts";

/**
 * Admin guide route
 */

import { settingsRead } from "#db/settings/read.ts";
import type { AuthSession } from "#routes/auth.ts";
import { guardedDestinationRoutes } from "#routes/route-gates.ts";
import { isBuilderEnabled } from "#shared/config.ts";
import { EMAIL_PROVIDER_LABELS, hostEmail } from "#shared/email.ts";
import {
  adminFormattingHelpPage,
  adminGuidePage,
} from "#templates/admin/guide.tsx";

const renderAdminGuide = (session: AuthSession) => {
  const hostEmailConfig = hostEmail.getHostConfig();
  return adminGuidePage(session, {
    builderEnabled: isBuilderEnabled(),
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
