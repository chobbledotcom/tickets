import * as v from "valibot";
import { ADMIN_API_RESOURCES } from "#shared/admin-api-resources.ts";

const serviceCosts = ADMIN_API_RESOURCES["service-costs"];

export type FakeCostOptions = {
  costFailure?: "refusal" | "lost answer" | "empty" | "edit";
};

type Charge = v.InferOutput<typeof serviceCosts.createBodySchema> & {
  id: number;
};

const costReceipt = (
  { amount, id, listing_id, memo }: Charge,
  replay: boolean,
  edited: boolean,
) => {
  const cost = {
    amount,
    date: "2026-11-24T00:00:00.000Z",
    id,
    listing_id,
    memo,
    revision: id,
  };
  const kind = edited ? "saved" : replay ? "replayed" : "recorded";
  return Response.json({ cost, kind }, { status: replay ? 200 : 201 });
};

/** A lost answer leaves the first charge in place for the next deploy. */
export const fakeServiceCosts = (
  options: FakeCostOptions,
  takeId: () => number,
) => {
  const costs: Charge[] = [];
  const route = async (request: Request, path: string) => {
    if (path !== `/api/admin/${serviceCosts.path}`) return null;
    const body = v.parse(serviceCosts.createBodySchema, await request.json());
    const { costFailure } = options;
    if (costFailure === "empty") return Response.json({});
    const failed = () =>
      Response.json({ error: `cost ${costFailure}` }, { status: 500 });
    if (costFailure === "refusal") return failed();
    const existing = costs.find(
      (row) => row.idempotency_key === body.idempotency_key,
    );
    const charge = existing ?? { ...body, id: takeId() };
    // single-assignment-ignore: the fake stores one charge per key
    if (!existing) costs.push(charge);
    if (costFailure === "lost answer") return failed();
    return costReceipt(charge, existing !== undefined, costFailure === "edit");
  };
  return { costs, route };
};
