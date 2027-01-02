/**
 * Google Wallet pass route - /gwallet/:token
 * Generates a signed JWT and redirects to the Google Wallet save URL.
 */

import { settingsRead } from "#db/settings/read.ts";
import { notFoundResponse } from "#features/http/response.ts";
import {
  createTokenRoute,
  tokenOutcomeFromResponse,
  WALLET_CACHE_CONTROL,
} from "#features/tickets/token-utils.ts";
import { buildGoogleWalletUrl } from "#shared/wallets/google-wallet.ts";
import { withPassData } from "./index.ts";

/** Handle GET /gwallet/:token — redirect to Google Wallet save URL */
const handleGoogleWalletGet = async (
  _request: Request,
  tokens: string[],
): Promise<Response> => {
  const config = settingsRead.googleWallet.config;
  if (!config) return notFoundResponse();

  return withPassData(tokens, async (passData) => {
    const saveUrl = await buildGoogleWalletUrl(passData, config);

    return new Response(null, {
      headers: {
        "Cache-Control": WALLET_CACHE_CONTROL,
        Location: saveUrl,
      },
      status: 302,
    });
  });
};

/** Route Google Wallet pass requests */
export const routeGoogleWallet = createTokenRoute("gwallet", {
  GET: async (request, tokens) =>
    tokenOutcomeFromResponse(
      tokens,
      await handleGoogleWalletGet(request, tokens),
    ),
});
