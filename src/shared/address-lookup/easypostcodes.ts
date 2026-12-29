/**
 * EasyPostcodes — UK postcode address lookup.
 *
 * https://easypostcodes.com/documentation — `GET /addresses/{postcode}` with
 * the API key in a `Key` header returns a JSON array of addresses. We keep
 * each ready-made `envelopeAddress.summaryLine` and its `latitude`/`longitude`
 * (used by the admin Logistics tab to pin a map).
 */

import * as v from "valibot";
import { mapNotNullish } from "#fp";
import { defineApiClient } from "#shared/api-client.ts";
import { apiFaultText, paramFault } from "#shared/param-faults.ts";
import {
  errorResult,
  okResult,
  type Result,
  tryResultAsync,
} from "#shared/result.ts";
import { ADDRESS_LOOKUP_PROVIDER_META } from "./meta.ts";
import type { AddressLookupProviderDefinition, AddressMatch } from "./types.ts";

const API_BASE = "https://api.easypostcodes.com/addresses/";

/** Ask for each address's coordinates too — without this flag the API omits
 * latitude/longitude entirely (they feed the Logistics tab's map pin). */
const GEO_QUERY = "?includeGeo=true";

/** The slice of each returned address we keep: the ready-made summary line
 * plus the coordinates (absent for ~0.03% of postcodes, for example brand-new ones). */
const EasypostcodesResponseSchema = v.array(
  v.object({
    envelopeAddress: v.optional(v.object({ summaryLine: v.string() })),
    latitude: v.optional(v.string()),
    longitude: v.optional(v.string()),
  }),
);

type EasypostcodesEntry = v.InferOutput<
  typeof EasypostcodesResponseSchema
>[number];

/** An entry's match, or undefined when it has no envelope address. A match
 * only carries coordinates when the entry has BOTH — half a location is no
 * location. */
const entryMatch = (entry: EasypostcodesEntry): AddressMatch | undefined => {
  const line = entry.envelopeAddress?.summaryLine;
  if (line === undefined) return;
  const coords =
    entry.latitude && entry.longitude
      ? { lat: entry.latitude, lng: entry.longitude }
      : { lat: "", lng: "" };
  return { ...coords, line };
};

const requestEntries = async (
  search: string,
  apiKey: string,
): Promise<Result<EasypostcodesEntry[]>> => {
  const client = defineApiClient({
    baseUrl: API_BASE,
    headers: () => ({ Key: apiKey }),
    unreadableError: (label) => `${label} returned an unexpected response`,
  });
  const response = await tryResultAsync(() =>
    client.request(
      encodeURIComponent(search) + GEO_QUERY,
      {},
      EasypostcodesResponseSchema,
      "EasyPostcodes lookup",
      { notFound: [] },
    ),
  );
  return response.ok
    ? response.value
    : errorResult(
        apiFaultText(
          paramFault(
            "lookup",
            "EasyPostcodes lookup",
            `failed: ${String(response.error)}`,
          ),
        ),
      );
};

/** Look up a normalised postcode against the EasyPostcodes API. An
 * unknown-but-well-formed postcode answers 404. That is a normal "no matches"
 * outcome, not a provider failure, so it reads (and caches) as the empty
 * list. */
export const fetchEasypostcodesAddresses = async (
  search: string,
  apiKey: string,
): Promise<Result<AddressMatch[]>> => {
  const found = await requestEntries(search, apiKey);
  return found.ok ? okResult(mapNotNullish(entryMatch)(found.value)) : found;
};

/** The EasyPostcodes provider definition. */
export const EASYPOSTCODES_PROVIDER: AddressLookupProviderDefinition = {
  ...ADDRESS_LOOKUP_PROVIDER_META.easypostcodes,
  fetchAddresses: fetchEasypostcodesAddresses,
};
