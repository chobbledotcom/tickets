import * as v from "valibot";
import { byId, requiredMapValue } from "#fp";
import {
  CreateStockAllocationBodySchema,
  type StockAllocationRowSchema,
} from "#shared/stock/allocations/wire.ts";
import { htmlPage } from "./fake-site.ts";

const day = "2026-12-30";
const instant = `${day}T00:00:00Z`;

export const fakeHires = (options: { refuseReturn?: boolean }) => {
  const rows: v.InferOutput<typeof StockAllocationRowSchema>[] = [];
  return async (request: Request, path: string): Promise<Response | null> => {
    if (path === "/api/admin/warehouse/forecast")
      return Response.json({ from: day });
    const stock = path.match(/^\/admin\/attendees\/(\d+)\/stock$/);
    if (stock) {
      const line = Number(stock[1]) + 100;
      return htmlPage(
        `<form action="${path}/allocate"><input name="listingAttendeeId" value="${line}"></form>`,
      );
    }
    if (path === "/api/admin/stock-allocations") {
      if (request.method === "GET")
        return Response.json({ "stock-allocations": rows });
      const body = v.parse(
        CreateStockAllocationBodySchema,
        await request.json(),
      );
      const allocation = {
        ...body,
        created: instant,
        id: rows.length + 1,
        revision: 1,
        updated_at: instant,
      };
      // single-assignment-ignore: fake stores the new allocation
      rows.push(allocation);
      return Response.json(
        { accessory_allocations: [], allocation, replayed: false },
        { status: 201 },
      );
    }
    const move = path.match(
      /^\/api\/admin\/stock-allocations\/(\d+)\/transition$/,
    );
    if (!move) return null;
    if (options.refuseReturn)
      return Response.json({ error: "return refused" }, { status: 409 });
    const row = requiredMapValue(byId(rows), Number(move[1]));
    Object.assign(row, { revision: row.revision + 1, status: "returned" });
    return Response.json({ allocation: row, warnings: [] });
  };
};
