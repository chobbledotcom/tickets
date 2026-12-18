import type * as v from "valibot";
import { stockAllocationApi } from "#shared/admin-api-stock-allocations.ts";
import type { Api } from "#test/blackbox/api.ts";
import {
  ALLOC_PATH,
  wireAnswer,
} from "#test/blackbox/stock/allocations/helpers.ts";

type Preview = v.InferOutput<
  typeof stockAllocationApi.custom.lossPreview.responseSchema
>;

export const previewLoss = async (api: Api, { id }: { id: number }) =>
  wireAnswer(
    await api.get(`${ALLOC_PATH}/${id}/loss-preview`),
    stockAllocationApi.custom.lossPreview.responseSchema,
  );

export const confirmLoss = async (
  api: Api,
  { allocation_id, preview_token, revision }: Preview,
) =>
  wireAnswer(
    await api.post(`${ALLOC_PATH}/${allocation_id}/transition`, {
      event: "mark_lost",
      preview_token,
      revision,
    }),
    stockAllocationApi.custom.transition.responseSchema,
  );
