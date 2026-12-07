// effects: pure
/**
 * Apple Wallet settings — host config (env vars) and settings namespace factories.
 *
 * Extracted from settings.ts to keep wallet-specific logic separate.
 */

import type { SigningCredentials } from "#shared/apple-wallet.ts";
import { createWalletSettingsKit } from "#shared/wallets/wallet-settings-types.ts";

/* jscpd:ignore-start -- declarative wallet field mapping data, not code */
export const appleWallet = createWalletSettingsKit<
  SigningCredentials,
  "passTypeId" | "teamId" | "signingCert" | "signingKey" | "wwdrCert"
>({
  build: (v) =>
    v.passTypeId && v.teamId && v.signingCert && v.signingKey && v.wwdrCert
      ? {
          passTypeId: v.passTypeId,
          signingCert: v.signingCert,
          signingKey: v.signingKey,
          teamId: v.teamId,
          wwdrCert: v.wwdrCert,
        }
      : null,
  fields: {
    passTypeId: {
      dbKey: "apple_wallet_pass_type_id",
      envKey: "APPLE_WALLET_PASS_TYPE_ID",
    },
    signingCert: {
      dbKey: "apple_wallet_signing_cert",
      envKey: "APPLE_WALLET_SIGNING_CERT",
    },
    signingKey: {
      dbKey: "apple_wallet_signing_key",
      envKey: "APPLE_WALLET_SIGNING_KEY",
    },
    teamId: {
      dbKey: "apple_wallet_team_id",
      envKey: "APPLE_WALLET_TEAM_ID",
    },
    wwdrCert: {
      dbKey: "apple_wallet_wwdr_cert",
      envKey: "APPLE_WALLET_WWDR_CERT",
    },
  },
});
/* jscpd:ignore-end */
