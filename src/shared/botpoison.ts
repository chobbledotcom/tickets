/**
 * Botpoison spam-protection verification.
 *
 * The browser solves a proof-of-work challenge (via the bundled
 * @botpoison/browser widget) and submits the resulting solution in a
 * `_botpoison` form field. This module verifies that solution server-side
 * against the Botpoison API using the secret key, so the secret key never
 * reaches the browser.
 */

import * as v from "valibot";
import { defineApiClient } from "#shared/api-client.ts";
import { getBotpoisonSecretKey } from "#shared/config.ts";
import { errorMessage } from "#shared/error-message.ts";
import { ErrorCode, logError } from "#shared/logger.ts";
import { tryResultAsync } from "#shared/result.ts";

/** Botpoison verification endpoint */
const BOTPOISON_VERIFY_URL = "https://api.botpoison.com/verify";

/** The shared Botpoison client. Its one call carries no auth header — the
 * secret travels in the JSON body — so the client only owns the URL join. */
const botpoisonClient = defineApiClient({
  baseUrl: BOTPOISON_VERIFY_URL,
  headers: () => ({}),
  parseError: (response) => `status=${response.status}`,
});

const VerdictSchema = v.object({ ok: v.boolean() });

/** Hidden form field populated by the browser widget with the solved challenge */
export const BOTPOISON_FIELD = "_botpoison";

const verificationFailed = (detail: string): "failed" => {
  logError({ code: ErrorCode.BOTPOISON_VERIFY, detail });
  return "failed";
};

/** Only a valid answer from the verifier can reject a submitted solution. */
export const verifyBotpoisonSolution = async (
  solution: string,
): Promise<"verified" | "refused" | "unavailable" | "failed"> => {
  if (!solution) return "refused";

  const secretKey = getBotpoisonSecretKey();
  if (!secretKey) return "unavailable";

  const reply = await tryResultAsync(() =>
    botpoisonClient.request(
      "",
      {
        body: JSON.stringify({ secretKey, solution }),
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        method: "POST",
      },
      VerdictSchema,
      "Botpoison verify",
    ),
  );
  if (!reply.ok) return verificationFailed(errorMessage(reply.error));
  const verdict = reply.value;
  if (!verdict.ok) return verificationFailed(verdict.error);
  return verdict.value.ok ? "verified" : "refused";
};
