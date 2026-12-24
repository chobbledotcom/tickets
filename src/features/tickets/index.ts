/**
 * Public ticket view routes - /t/:tokens and /t/:token/svg
 * Displays ticket information for attendees using their ticket tokens.
 * The SVG endpoint serves individual QR codes for CDN caching.
 */

import {
  type OrderModifierLine,
  orderModifierLinesPart,
} from "#accounting/queries.ts";
import { hmacHash } from "#crypto/hashing.ts";
import { readPage } from "#db/fill-together.ts";
import { packageDisplaysPart } from "#db/groups/package-display.ts";
import { pageImageUrls } from "#db/image-urls.ts";
import { getModifierNamesByIds } from "#db/modifiers.ts";
import { settingsRead } from "#db/settings/read.ts";
import { requiredMapValue, unique } from "#fp";
import { t } from "#i18n";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import {
  type ModifierLine,
  splitModifiersAcrossCards,
  splitTaxAcrossCards,
} from "#routes/tickets/modifier-shares.ts";
import {
  createTokenRoute,
  resolveTokenEntries,
  type TokenEntry,
  type TokenLookupOutcome,
  withTokenRateLimit,
} from "#routes/tickets/token-utils.ts";
import type { PathMethodRoute } from "#routes/types.ts";
import { signAttachmentUrl } from "#shared/attachment-url.ts";
import { PUBLIC_IMMUTABLE } from "#shared/cache-headers.ts";
import { generateQrSvg } from "#shared/qr.ts";
import { addedTaxByOrder } from "#shared/tax/added.ts";
import { taxAssessmentsPart } from "#shared/tax/store.ts";
import { buildCheckinUrl } from "#shared/ticket-url.ts";
import { type TicketCard, ticketViewPage } from "#templates/tickets.tsx";

/** Build a ticket card for one entry, keyed by that entry's OWN token. Keying on
 * the row's real token keeps multi-token attendees on separate cards and QRs.
 * Package collapsing also buckets by (token, package) without merging attendees.
 * This view does not decrypt, so the token comes from the URL by index.
 * `ticket_token` on the attendee is only populated after decryption. */
const buildTicketCard = async (
  entry: TokenEntry,
  token: string,
  modifiers: readonly ModifierLine[],
  tax: number,
): Promise<TicketCard> => {
  const attachmentUrl = entry.listing.attachmentUrl
    ? await signAttachmentUrl(entry.listing.id, entry.attendee.id)
    : undefined;
  return {
    ...(attachmentUrl !== undefined ? { attachmentUrl } : {}),
    entry,
    ...(modifiers.length > 0 ? { modifiers } : {}),
    ...(tax > 0 ? { tax } : {}),
    token,
  };
};

/** A deleted modifier keeps its amount under the generic price change label. */
const modifierSharesFor = async (
  entries: readonly TokenEntry[],
  lines: Map<string, OrderModifierLine[]>,
) => {
  const names = await getModifierNamesByIds(
    unique(
      [...lines.values()].flatMap((order) =>
        order.map((line) => line.modifierId),
      ),
    ),
  );
  const named = new Map(
    [...lines].map(([order, orderLines]) => [
      order,
      orderLines.map(
        (line): ModifierLine => ({
          amount: line.amount,
          name: names.get(line.modifierId) ?? t("tickets.modifier_fallback"),
        }),
      ),
    ]),
  );
  return splitModifiersAcrossCards(entries, named);
};

const withResolvedEntries =
  (render: (entries: TokenEntry[], tokens: string[]) => Promise<Response>) =>
  async (_request: Request, tokens: string[]): Promise<TokenLookupOutcome> => {
    const { entries, failedTokens } = await resolveTokenEntries(tokens);
    return {
      failedTokens,
      response:
        entries.length === 0
          ? await notFoundResponse()
          : await render(entries, tokens),
    };
  };

const handleTicketView = withResolvedEntries(async (entries, tokens) => {
  // This view does not decrypt, so each resolved attendee carries only its token
  // INDEX. Map every URL token to its index, then re-attach the matching token to
  // each card so cards key by their real token.
  const tokenByIndex = new Map(
    await Promise.all(tokens.map(async (t) => [await hmacHash(t), t] as const)),
  );
  const { lines, taxes, packageDisplays } = await readPage({
    images: pageImageUrls([
      ...entries.map((entry) => entry.listing.description),
      settingsRead.siteFooter,
    ]),
    lines: orderModifierLinesPart(
      entries.map((entry) => entry.ledgerEventGroup),
    ),
    packageDisplays: packageDisplaysPart(
      entries.map((entry) => entry.attendee.package_group_id),
    ),
    taxes: taxAssessmentsPart(entries.map((entry) => entry.attendee.id)),
  });
  const shares = await modifierSharesFor(entries, lines);
  const taxShares = splitTaxAcrossCards(entries, addedTaxByOrder(taxes));
  const cards = await Promise.all(
    entries.map((entry) =>
      buildTicketCard(
        entry,
        requiredMapValue(tokenByIndex, entry.attendee.ticket_token_index),
        requiredMapValue(shares, entry),
        taxShares.get(entry) ?? 0,
      ),
    ),
  );
  return htmlResponse(
    ticketViewPage(
      cards,
      settingsRead.appleWallet.hasConfig,
      settingsRead.googleWallet.hasConfig,
      packageDisplays,
    ),
  );
});

/** Handle GET /t/:token/svg — serve QR code SVG for CDN caching */
const handleTicketSvg = async (token: string): Promise<Response> => {
  const { entries } = await resolveTokenEntries([token]);
  if (entries.length === 0) return notFoundResponse();
  const svg = await generateQrSvg(buildCheckinUrl(token));
  return new Response(svg, {
    headers: {
      "cache-control": PUBLIC_IMMUTABLE,
      "content-type": "image/svg+xml",
    },
  });
};

/** Match /t/:token/svg path, returning the token if matched */
const matchSvgPath = (path: string): string | null => {
  const match = path.match(/^\/t\/([^/+]+)\/svg$/);
  return match?.[1] ?? null;
};

/** Token-based route for the regular ticket view */
const tokenRoute = createTokenRoute("t", { GET: handleTicketView });

/** Route ticket view and SVG requests */
export const routeTicketView: PathMethodRoute = (request, path, method) => {
  if (method === "GET") {
    const svgToken = matchSvgPath(path);
    if (svgToken) {
      return withTokenRateLimit([svgToken], () => handleTicketSvg(svgToken));
    }
  }
  return tokenRoute(request, path, method);
};
