/**
 * The minimal subset of Apple's PassKit web service protocol. Several endpoints
 * are stubs.
 *
 * There is no device tracking and no update timestamp. The service always says
 * "everything is updated", so a device re-downloads the pass on every manual
 * refresh.
 */

import { settingsRead } from "#db/settings/read.ts";
import { createRouter, defineRoutes } from "#features/http/router.ts";
import { withTokenRateLimit } from "#features/tickets/token-utils.ts";
import {
  type SigningCredentials,
  trimAuthToken,
} from "#shared/apple-wallet/index.ts";
import { logDebug } from "#shared/logger/index.ts";
import type { ResponseHandler } from "#shared/response/steps.ts";
import { buildPkpassForToken } from "./index.ts";

const JSON_HEADERS = { "Content-Type": "application/json" } as const;

/** Check passType against config, then run handler or return a failure. */
const withVerifiedPass =
  (failStatus: number) =>
  (
    handler: ResponseHandler<[config: SigningCredentials]>,
  ): ResponseHandler<[passType: string]> =>
  (passType) => {
    const config = settingsRead.appleWallet.config;
    return config && passType === config.passTypeId
      ? handler(config)
      : new Response(null, { status: failStatus });
  };

/** Stub: accept device registration */
const handleRegister = () => new Response(null, { status: 201 });

/** Stub: accept device unregistration */
const handleUnregister = () => new Response(null, { status: 200 });

/** Return all tokens for this pass type — always says "updated" */
const handleGetTokens = (
  request: Request,
  params: { _device: string; passType: string },
) =>
  withVerifiedPass(204)((_config) => {
    const authHeader = request.headers.get("Authorization") ?? "";
    const rawToken = authHeader.replace(/^ApplePass\s+/i, "");
    if (!rawToken) {
      logDebug("Wallet", "Registrations request without Authorization header");
      return new Response(null, { status: 204 });
    }
    const token = trimAuthToken(rawToken);

    // Ignore passesUpdatedSince — always return the token as updated
    return new Response(
      JSON.stringify({
        lastUpdated: String(Date.now()),
        serialNumbers: [token],
      }),
      { headers: JSON_HEADERS, status: 200 },
    );
  })(params.passType);

/** Serve a fresh .pkpass for the given token */
const handleGetPass = (
  _request: Request,
  params: { passType: string; token: string },
) =>
  withVerifiedPass(404)((config) =>
    withTokenRateLimit([params.token], () =>
      buildPkpassForToken(params.token, config),
    ),
  )(params.passType);

/** Stub: accept log messages from devices */
const handleLog = () => new Response(null, { status: 200 });

export const routeWalletWebservice = createRouter(
  defineRoutes({
    "DELETE /v1/devices/:_device/registrations/:_passType/:_token":
      handleUnregister,
    "GET /v1/devices/:_device/registrations/:passType": handleGetTokens,
    "GET /v1/passes/:passType/:token": handleGetPass,
    "POST /v1/devices/:_device/registrations/:_passType/:_token":
      handleRegister,
    "POST /v1/log": handleLog,
  }),
);
