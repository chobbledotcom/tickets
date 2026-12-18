/** Shared HTML and JSON API responses when a pool, kit, or listing-link edit
 *  changes requirements or credits on active customer orders. */

import { pick } from "@std/collections/pick";
import { hydrateImpactAttendeeNames } from "#db/stock/forecast/catalog-impact.ts";
import { t } from "#i18n";
import { htmlResponse, jsonResponse } from "#routes/response.ts";
import type { AdminDestinationId } from "#shared/admin-surface.ts";
import type { FormParams } from "#shared/form-data.ts";
import { requireRequestPrivateKey } from "#shared/session-private-key.ts";
import {
  type CatalogEditImpact,
  wireCatalogImpactConflict,
} from "#shared/stock/forecast/catalog-impact.ts";
import { stockImpactConfirmPage } from "#templates/admin/stock/impact-confirm.tsx";
import type { AdminSession } from "#types";

const IGNORED_REPOST_FIELDS: readonly string[] = [
  "confirmImpact",
  "csrf_token",
];

/** Read the optional HTML impact confirmation token from a posted form. */
export const formConfirmImpact = (form: FormParams): string | undefined => {
  const raw = form.getString("confirmImpact");
  return raw === "" ? undefined : raw;
};

/** Read the optional JSON API `confirm_impact` token from an object body. */
export const bodyConfirmImpact = (
  body: Record<string, unknown>,
): string | undefined =>
  typeof body.confirm_impact === "string" && body.confirm_impact !== ""
    ? body.confirm_impact
    : undefined;

/** Build the 409 JSON API conflict response for a catalog impact refusal. */
export const catalogImpactApiResponse = (
  impact: CatalogEditImpact,
  stale: boolean,
): Response =>
  jsonResponse(
    wireCatalogImpactConflict({
      affectedOrders: impact.affected.map((entry) =>
        pick(entry, [
          "attendeeId",
          "changes",
          "listingAttendeeId",
          "listingName",
        ]),
      ),
      code: "impact_confirmation_required",
      confirmImpact: impact.fingerprint,
      error: t(
        stale ? "stock.impact.error.changed" : "stock.impact.error.required",
      ),
    }),
    409,
  );

/** Decrypt affected customer names and render the HTML impact confirmation page. */
export const catalogImpactHtmlResponse = async (input: {
  readonly action: string;
  readonly cancelHref: string;
  readonly form: FormParams;
  readonly impact: CatalogEditImpact;
  readonly route: AdminDestinationId;
  readonly session: AdminSession;
}): Promise<Response> => {
  const hydrated = await hydrateImpactAttendeeNames(
    input.impact,
    requireRequestPrivateKey,
  );
  const fields: (readonly [string, string])[] = [
    ...input.form.entries(),
  ].filter(([name]) => !IGNORED_REPOST_FIELDS.includes(name));
  return htmlResponse(
    stockImpactConfirmPage(
      {
        action: input.action,
        cancelHref: input.cancelHref,
        fields,
        impact: hydrated,
        route: input.route,
        stale: formConfirmImpact(input.form) !== undefined,
      },
      input.session,
    ),
    409,
  );
};
