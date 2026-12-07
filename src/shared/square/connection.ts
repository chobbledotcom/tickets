// effects: pure
import { settingsRead } from "#db/settings/read.ts";
import {
  type CredentialCheck,
  refusedCredential,
} from "#shared/credential-check.ts";
import type { GetSquareClient } from "#shared/square/client.ts";
import type { SquareLocation } from "#shared/square/wire.ts";

/** The operator-facing result of checking the stored Square configuration. */
export type SquareConnectionTestResult = {
  ok: boolean;
  accessToken: CredentialCheck;
  /** The chosen place, named as Square names it, plus what we make of it. */
  location: Pick<SquareLocation, "name" | "status"> & {
    configured: boolean;
    locationId?: string | undefined;
    error?: string | undefined;
  };
  webhook: { configured: boolean; error?: string };
};

/** Match the stored Square location ID against the account's locations. */
const resolveSquareLocation = (
  locations: readonly SquareLocation[],
  locationId: string,
): SquareConnectionTestResult["location"] => {
  if (!locationId) {
    return { configured: false, error: "No location ID configured" };
  }
  const match = locations.find((location) => location.id === locationId);
  return match
    ? {
        configured: true,
        locationId,
        name: match.name,
        status: match.status,
      }
    : {
        configured: false,
        error: "Location ID not found in account",
        locationId,
      };
};

/** Report whether a webhook signature key is stored. */
const squareWebhookStatus = (
  webhookKey: string,
): SquareConnectionTestResult["webhook"] =>
  webhookKey
    ? { configured: true }
    : { configured: false, error: "No webhook signature key configured" };

/** Failed Square connection result before location or webhook checks run. */
const failedSquareConnection = (
  accessToken: CredentialCheck,
): SquareConnectionTestResult => ({
  accessToken,
  location: { configured: false },
  ok: false,
  webhook: { configured: false },
});

/** Check the access token, chosen location, and webhook key. */
export const testSquareConnection = async (
  getClient: GetSquareClient,
): Promise<SquareConnectionTestResult> => {
  const client = await getClient();
  if (!client) {
    return failedSquareConnection({
      error: "No Square access token configured",
      valid: false,
    });
  }

  try {
    const { locations } = await client.locations.list();
    const location = resolveSquareLocation(
      locations,
      settingsRead.square.locationId,
    );
    const webhook = squareWebhookStatus(
      settingsRead.square.webhookSignatureKey,
    );
    return {
      accessToken: {
        mode: settingsRead.square.sandbox ? "sandbox" : "production",
        valid: true,
      },
      location,
      ok: location.configured && webhook.configured,
      webhook,
    };
  } catch (error) {
    return failedSquareConnection(refusedCredential(error));
  }
};
