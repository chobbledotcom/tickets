import { requiredMapValue } from "#fp";
import { FORM_TOKEN, htmlPage, redirect } from "./fake-site.ts";

export type FakeFormOptions = {
  /** Refuse the page item form. */
  refusePageItem?: boolean;
  /** Refuse reading the service events list page. */
  refuseServicingList?: boolean;
  /** Refuse creating a service event. */
  refuseServicingCreate?: boolean;
  /** Refuse reading a service event edit page. */
  refuseServicingRead?: boolean;
  /** Refuse recording a service cost with HTTP 400. */
  refuseServicingCost?: boolean;
  /** Redirect back on cost submit (HTTP 302) without storing the cost. */
  dropServicingCost?: boolean;
};

export type FakeServicingEvent = {
  readonly holds: Readonly<Record<string, string>>;
  readonly id: number;
  readonly name: string;
  readonly startDate: string;
};

export type FakeServicingCost = {
  readonly amount: string;
  readonly eventId: number;
  readonly key: string;
  readonly memo: string;
  readonly targetListingId: string;
};

const SERVICING_EDIT_PATTERN = /^\/admin\/servicing\/(\d+)$/;

/** Fake admin HTML form routes (`/items` and `/admin/servicing*`) for `fakeSeedSite`. */
export const fakeAdminFormRoutes = (
  takeId: () => number,
  options: FakeFormOptions,
) => {
  const pageItems: { listingId: number; pageId: number }[] = [];
  const events: FakeServicingEvent[] = [];
  const costs: FakeServicingCost[] = [];

  const pageItemRoute = async (
    request: Request,
    pathname: string,
  ): Promise<Response> => {
    const pageId = Number(pathname.split("/")[4]);
    if (request.method === "GET") {
      const itemForms = pageItems
        .filter((item) => item.pageId === pageId)
        .map(
          (item) =>
            `<form method="post" action="/admin/site/pages/${pageId}/items/listing/${item.listingId}/remove">${FORM_TOKEN}</form>`,
        )
        .join("");
      const addForm = `<form method="post" action="/admin/site/pages/${pageId}/items">${FORM_TOKEN}<input type="hidden" name="itemType" value="listing"></form>`;
      return htmlPage(itemForms + addForm);
    }
    if (options.refusePageItem === true) return htmlPage("refused", 400);
    const body = new URLSearchParams(await request.text());
    // single-assignment-ignore: test fake records the new page item
    pageItems.push({ listingId: Number(body.get("itemId")), pageId });
    return redirect(`/admin/site/pages/${pageId}/items`);
  };

  const servicingListPage = (): Response => {
    if (options.refuseServicingList === true) {
      return htmlPage("servicing list refused", 500);
    }
    const links = events
      .map(
        (event) => `<a href="/admin/servicing/${event.id}">${event.name}</a>`,
      )
      .join("");
    return htmlPage(`<table><tbody>${links}</tbody></table>`);
  };

  const newServicingRoute = async (request: Request): Promise<Response> => {
    if (request.method === "GET") {
      return htmlPage(
        `<form method="post" action="/admin/servicing/new">${FORM_TOKEN}</form>`,
      );
    }
    if (options.refuseServicingCreate === true) {
      return htmlPage("servicing create refused", 400);
    }
    const body = new URLSearchParams(await request.text());
    const holds = Object.fromEntries(
      [...body.entries()].filter(([key]) => key.startsWith("quantity")),
    );
    const id = takeId();
    // single-assignment-ignore: test fake records created service event
    events.push({
      holds,
      id,
      name: body.get("name") ?? "",
      startDate: body.get("startDate") ?? "",
    });
    return redirect(`/admin/servicing/${id}`);
  };

  const readServicingEvent = (id: number): Response => {
    if (options.refuseServicingRead === true) {
      return htmlPage("servicing read refused", 500);
    }
    const eventCosts = costs.filter((cost) => cost.eventId === id);
    const section =
      eventCosts.length === 0
        ? ""
        : `<section id="servicing-costs">${eventCosts
            .map((cost) => `<tr><td>${cost.memo}</td></tr>`)
            .join("")}</section>`;
    return htmlPage(
      `<form id="servicing-cost-form" method="post" action="/admin/servicing/${id}">${FORM_TOKEN}</form>${section}`,
    );
  };

  const recordServicingCost = async (
    request: Request,
    id: number,
  ): Promise<Response> => {
    if (options.refuseServicingCost === true) {
      return htmlPage("servicing cost refused", 400);
    }
    if (options.dropServicingCost === true) {
      return redirect(`/admin/servicing/${id}`);
    }
    const body = new URLSearchParams(await request.text());
    // single-assignment-ignore: test fake records created service cost
    costs.push({
      amount: body.get("amount") ?? "",
      eventId: id,
      key: body.get("costIdempotencyKey") ?? "",
      memo: body.get("memo") ?? "",
      targetListingId: body.get("targetListingId") ?? "",
    });
    return redirect(`/admin/servicing/${id}`);
  };

  const editServicingRoute = async (
    request: Request,
    id: number,
  ): Promise<Response> => {
    requiredMapValue(new Map(events.map((entry) => [entry.id, entry])), id);
    return request.method === "GET"
      ? readServicingEvent(id)
      : await recordServicingCost(request, id);
  };

  const handleServicing = async (
    request: Request,
    pathname: string,
  ): Promise<Response> => {
    if (pathname === "/admin/servicing") return servicingListPage();
    if (pathname === "/admin/servicing/new") {
      return await newServicingRoute(request);
    }
    const match = pathname.match(SERVICING_EDIT_PATTERN);
    return match === null
      ? htmlPage("not found", 404)
      : await editServicingRoute(request, Number(match[1]));
  };

  const handle = (
    request: Request,
    pathname: string,
  ): Promise<Response | null> => {
    if (pathname.endsWith("/items")) return pageItemRoute(request, pathname);
    if (pathname.startsWith("/admin/servicing")) {
      return handleServicing(request, pathname);
    }
    return Promise.resolve(null);
  };

  return {
    costs,
    events,
    handle,
    pageItems,
  };
};
