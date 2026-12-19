import * as v from "valibot";
import { byId, requiredMapValue } from "#fp";
import {
  CreateStockAllocationBodySchema,
  type StockAllocationRowSchema,
  TransferHoldBodySchema,
} from "#shared/stock/allocations/wire.ts";
import {
  CreateStockHoldBodySchema,
  type StockHoldRowSchema,
} from "#shared/stock/hold-wire.ts";
import { htmlPage } from "./fake-site.ts";

const day = "2026-12-30";
const instant = `${day}T00:00:00Z`;

export const fakeHires = (options: { refuseReturn?: boolean }) => {
  const rows: v.InferOutput<typeof StockAllocationRowSchema>[] = [];
  const holds: v.InferOutput<typeof StockHoldRowSchema>[] = [];
  const allocate = async (request: Request, transfer: boolean) => {
    if (request.method === "GET")
      return Response.json({ "stock-allocations": rows });
    const body = v.parse(
      transfer ? TransferHoldBodySchema : CreateStockAllocationBodySchema,
      await request.json(),
    );
    const id = rows.length + 1;
    if ("hold_id" in body) {
      const hold = requiredMapValue(byId(holds), body.hold_id);
      if (
        hold.stock_item_id !== body.stock_item_id ||
        hold.revision !== body.hold_revision ||
        hold.quantity !== body.quantity ||
        hold.outcome !== "open"
      ) {
        return Response.json({ error: "hold changed" }, { status: 409 });
      }
      Object.assign(hold, {
        allocation_id: id,
        outcome: "transferred",
        revision: hold.revision + 1,
      });
    }
    const allocation = {
      ...body,
      created: instant,
      id,
      revision: 1,
      status: "status" in body ? body.status : ("reserved" as const),
      updated_at: instant,
    };
    // single-assignment-ignore: fake stores the new allocation
    rows.push(allocation);
    return Response.json(
      { accessory_allocations: [], allocation, replayed: false },
      { status: 201 },
    );
  };

  const returnStock = (path: string) => {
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

  const handle = async (
    request: Request,
    path: string,
  ): Promise<Response | null> => {
    if (path === "/api/admin/warehouse/forecast")
      return Response.json({
        alert_count: 0,
        bookings_needing_stock: 0,
        days: [],
        from: day,
        out_of_service_items: 0,
        plan_groups: [],
        shortage_days: 0,
        to: "2026-12-31",
        undated_active_allocations: 0,
        undated_alerts: [],
      });
    const stock = path.match(/^\/admin\/attendees\/(\d+)\/stock$/);
    if (stock) {
      const line = Number(stock[1]) + 100;
      return htmlPage(
        `<form action="${path}/allocate">
          <input name="listingAttendeeId" value="${line}">
          <input name="expectedDated" value="1">
          <input name="expectedStartDay" value="${day}">
          <input name="expectedEndDay" value="2026-12-31">
          <input name="expectedOrderQuantity" value="1">
        </form>`,
      );
    }
    if (path === "/api/admin/stock-holds") {
      const body = v.parse(CreateStockHoldBodySchema, await request.json());
      const hold = {
        allocation_id: null,
        first_day: day,
        held_for: body.held_for,
        id: holds.length + 1,
        last_day: body.last_day,
        outcome: "open" as const,
        quantity: body.quantity,
        revision: 1,
        stock_item_id: body.stock_item_id,
      };
      // single-assignment-ignore: fake stores the new hold
      holds.push(hold);
      return Response.json({ hold, replayed: false }, { status: 201 });
    }
    const transfer = path === "/api/admin/stock-allocations/transfer-hold";
    return path === "/api/admin/stock-allocations" || transfer
      ? allocate(request, transfer)
      : returnStock(path);
  };
  return { handle, holds };
};
