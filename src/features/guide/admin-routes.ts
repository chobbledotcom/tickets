import { defineAdminRoutes } from "#features/admin/route-tables.ts";

/**
 * Admin guide route
 */

import { settingsRead } from "#db/settings/read.ts";
import { authPageAt } from "#features/http/route-gates.ts";
import { isBuilderEnabled } from "#shared/config.ts";
import { hostEmail } from "#shared/email/index.ts";
import { EMAIL_PROVIDER_LABELS } from "#shared/email/providers.ts";
import { navCtx } from "#templates/admin/nav.tsx";
import { adminFormattingHelpPage, adminGuidePage } from "./templates.tsx";

/**
 * Handle GET /admin/guide
 */
const handleAdminGuideGet = authPageAt("/admin/guide")((session) => {
  const hostEmailConfig = hostEmail.getHostConfig();
  return adminGuidePage(
    session,
    {
      builderEnabled: isBuilderEnabled(),
      hostAppleWalletPassTypeId:
        settingsRead.appleWallet.hostConfig?.passTypeId ?? null,
      hostEmailFromAddress: hostEmailConfig?.fromAddress ?? null,
      hostEmailProvider: hostEmailConfig
        ? EMAIL_PROVIDER_LABELS[hostEmailConfig.provider]
        : null,
      hostGoogleWalletIssuerId:
        settingsRead.googleWallet.hostConfig?.issuerId ?? null,
    },
    navCtx(session.adminLevel),
  );
});

/**
 * The markdown formatting help linked from markdown field hints. Content
 * roles, editors included, can open it. It shows only the editor-safe Text
 * Formatting section, never the full staff guide.
 */
const handleAdminFormattingGet = authPageAt("/admin/formatting")((session) =>
  adminFormattingHelpPage(session),
);

export const adminHandlers = defineAdminRoutes({
  "GET /admin/formatting": handleAdminFormattingGet,
  "GET /admin/guide": handleAdminGuideGet,
});
