import { requiredMapValue } from "#fp";
import type { Send } from "#scripts/preview/site-client.ts";
import { STOCK_SYSTEM } from "#shared/stock/system.ts";
import {
  type AnyRow,
  type JsonBody,
  planStockTransition,
  type ResourceKind,
  seedRowBuilders,
} from "./fake-seed-rows.ts";
import { FORM_TOKEN, htmlPage, loginPage, redirect } from "./fake-site.ts";

export type FakeSeedOptions = {
  /** The status of each setup page request, in order. The last one repeats. */
  setupAnswers?: number[];
  loginRefused?: boolean;
  /** Answer this many feature saves with the update lock (503). */
  updateModeFirst?: number;
  /** Answer this many feature page reads with the update page text. */
  updateTextFirst?: number;
  /** Refuse the form that turns on this feature. */
  refuseFeature?: string;
  /** Show this feature as in use, so its page offers no switch. */
  inUseFeature?: string;
  /** Refuse the create call for this resource. */
  refuseCreate?: ResourceKind;
  /** Refuse the transition call for this stock resource. */
  refuseTransition?: "item" | "location";
  /** Refuse attaching a kit accessory link. */
  refuseAttachAccessory?: boolean;
  /** Refuse attaching a stock-item listing link. */
  refuseAttachListing?: boolean;
  /** Refuse the update call for this resource. */
  refuseUpdate?: "category" | "image" | "listing" | "page";
  /** Answer a review create without the group link. */
  dropReviewGroupLink?: boolean;
  /** Refuse the page item form. */
  refusePageItem?: boolean;
  /** Refuse the home page read. */
  refuseHomeRead?: boolean;
  /** Refuse the home page write. */
  refuseHomeWrite?: boolean;
  /** Refuse the listings page read. */
  refuseListingsRead?: boolean;
  /** Refuse the listings page write. */
  refuseListingsWrite?: boolean;
};

const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" },
    status,
  });

/** A site that answers the login, feature forms, page-item forms, and admin
 * API resources that the preview seed uses. */
export const fakeSeedSite = (options: FakeSeedOptions = {}) => {
  const calls: string[] = [];
  const features = new Set<string>();
  const rows: Record<ResourceKind, AnyRow[]> = {
    attendee: [],
    attribute: [],
    category: [],
    group: [],
    image: [],
    item: [],
    listing: [],
    location: [],
    page: [],
    review: [],
  };
  const transitions: {
    event: string;
    id: number;
    kind: "item" | "location";
  }[] = [];
  const kitLinks: {
    accessory_item_id: number;
    packed_inside_parent: boolean;
    parent_item_id: number;
    quantity_required: number;
    required_in_kit: boolean;
  }[] = [];
  const listingLinks: {
    listing_id: number;
    quantity_required: number;
    stock_item_id: number;
  }[] = [];
  const pageItems: { listingId: number; pageId: number }[] = [];
  const listingsPage = {
    content: "",
    listing_mode: "text",
    public_listings_mode: "default",
  };
  const state = {
    homeContent: "",
    nextId: 1,
    setupRequests: 0,
    updateMode: options.updateModeFirst ?? 0,
    updateText: options.updateTextFirst ?? 0,
  };

  const takeId = (): number => {
    const id = state.nextId;
    // single-assignment-ignore: test fake assigns sequential ids
    state.nextId = id + 1;
    return id;
  };

  const buildRow = seedRowBuilders(options.dropReviewGroupLink);

  const API_ROUTES: Record<
    string,
    { kind: ResourceKind; list?: () => unknown }
  > = {
    "/api/admin/attendees": { kind: "attendee" },
    "/api/admin/attributes": {
      kind: "attribute",
      list: () => ({ attributes: rows.attribute }),
    },
    "/api/admin/categories": {
      kind: "category",
      list: () => ({ categories: rows.category }),
    },
    "/api/admin/groups": {
      kind: "group",
      list: () => ({ groups: rows.group }),
    },
    "/api/admin/images": {
      kind: "image",
      list: () => ({ images: rows.image }),
    },
    "/api/admin/listings": {
      kind: "listing",
      list: () => ({ currency: "GBP", listings: rows.listing }),
    },
    "/api/admin/reviews": {
      kind: "review",
      list: () => ({ reviews: rows.review }),
    },
    "/api/admin/site-pages": {
      kind: "page",
      list: () => ({ "site-pages": rows.page }),
    },
    "/api/admin/stock-items": {
      kind: "item",
      list: () => ({ "stock-items": rows.item }),
    },
    "/api/admin/stock-locations": {
      kind: "location",
      list: () => ({ "stock-locations": rows.location }),
    },
  };

  const featurePage = (slug: string): Response =>
    htmlPage(
      slug === options.inUseFeature
        ? '<form method="post" action="/admin/images"></form>'
        : `<form method="post" action="/admin/features/${slug}">${FORM_TOKEN}<input type="checkbox" name="enabled" value="true"${features.has(slug) ? " checked" : ""}></form>`,
    );

  const setup = (): Response => {
    const answers = options.setupAnswers ?? [302];
    const status = answers[Math.min(state.setupRequests, answers.length - 1)];
    // single-assignment-ignore: test fake counts setup answers
    state.setupRequests += 1;
    return status === 302 ? redirect("/admin") : htmlPage("not ready", status);
  };

  const saveFeature = async (
    slug: string,
    request: Request,
  ): Promise<Response> => {
    if (state.updateMode > 0) {
      // single-assignment-ignore: test fake counts update lock answers
      state.updateMode -= 1;
      return htmlPage("updating", 503);
    }
    const body = new URLSearchParams(await request.text());
    if (body.get("enabled") !== "true" || slug === options.refuseFeature) {
      return htmlPage("refused", 400);
    }
    // single-assignment-ignore: test fake records enabled features
    features.add(slug);
    return redirect(`/admin/features/${slug}`);
  };

  const create = async (
    kind: ResourceKind,
    request: Request,
  ): Promise<Response> => {
    if (options.refuseCreate === kind) {
      return json({ error: `${kind} refused` }, 500);
    }
    const row = buildRow[kind](takeId(), (await request.json()) as JsonBody);
    // single-assignment-ignore: test fake records created row
    rows[kind].push(row);
    return json({ [kind]: row }, 201);
  };

  const featureRoute = async (
    request: Request,
    pathname: string,
  ): Promise<Response> => {
    const slug = pathname.slice("/admin/features/".length);
    if (request.method !== "GET") return await saveFeature(slug, request);
    if (state.updateText > 0) {
      // single-assignment-ignore: test fake counts update page reads
      state.updateText -= 1;
      return htmlPage("The site is being updated.");
    }
    return featurePage(slug);
  };

  const fixedPages = {
    home: {
      read: () => ({ content: state.homeContent, name: "home" }),
      refusedRead: options.refuseHomeRead === true,
      refusedWrite: options.refuseHomeWrite === true,
      write: (body: { content: string }) => {
        // single-assignment-ignore: test fake stores home page text
        state.homeContent = body.content;
      },
    },
    listings: {
      read: () => ({ ...listingsPage, name: "listings" }),
      refusedRead: options.refuseListingsRead === true,
      refusedWrite: options.refuseListingsWrite === true,
      write: (body: Partial<typeof listingsPage>) =>
        Object.assign(listingsPage, body),
    },
  };

  const fixedPageRoute = async (
    request: Request,
    name: "home" | "listings",
  ): Promise<Response> => {
    const spec = fixedPages[name];
    if (spec.refusedRead) return json({ error: `${name} refused` }, 500);
    if (request.method === "PUT") {
      if (spec.refusedWrite) return json({ error: `${name} refused` }, 500);
      const body: { content: string } = await request.json();
      spec.write(body);
    }
    return json({ page: spec.read() });
  };

  const updateRowRoute = async (
    request: Request,
    pathname: string,
  ): Promise<Response | null> => {
    const match = pathname.match(
      /^(\/api\/admin\/(?:categories|images|listings|site-pages))\/(\d+)$/,
    );
    if (request.method !== "PUT" || match === null) return null;
    const { kind } = requiredMapValue(
      new Map(Object.entries(API_ROUTES)),
      match[1]!,
    );
    if (options.refuseUpdate === kind) {
      return json({ error: `${kind} update refused` }, 500);
    }
    const row = requiredMapValue(
      new Map(rows[kind].map((entry) => [entry.id, entry])),
      Number(match[2]),
    );
    Object.assign(row, (await request.json()) as JsonBody);
    return json({ [kind]: row });
  };

  const transitionRoute = async (
    request: Request,
    pathname: string,
  ): Promise<Response | null> => {
    const match = pathname.match(
      /^\/api\/admin\/stock-(items|locations)\/(\d+)\/transition$/,
    );
    if (request.method !== "POST" || match === null) return null;
    const kind = match[1] === "items" ? "item" : "location";
    if (options.refuseTransition === kind) {
      return json({ error: `${kind} transition refused` }, 409);
    }
    const id = Number(match[2]);
    const row = requiredMapValue(
      new Map(rows[kind].map((entry) => [entry.id, entry])),
      id,
    );
    const rawBody = await request.json();
    const planned =
      kind === "item"
        ? planStockTransition(STOCK_SYSTEM.machines.item, row, rawBody)
        : planStockTransition(STOCK_SYSTEM.machines.location, row, rawBody);
    Object.assign(row, planned.value);
    // single-assignment-ignore: test fake logs applied stock transitions
    transitions.push({ event: planned.event, id, kind });
    return json({ [kind]: row });
  };

  const accessoryRoute = async (
    request: Request,
    pathname: string,
  ): Promise<Response | null> => {
    const match = pathname.match(
      /^\/api\/admin\/stock-items\/(\d+)\/accessories$/,
    );
    if (match === null) return null;
    const parentId = Number(match[1]);
    if (request.method === "GET") {
      return json({
        accessories: kitLinks.filter(
          (link) => link.parent_item_id === parentId,
        ),
        parents: kitLinks.filter((link) => link.accessory_item_id === parentId),
      });
    }
    if (options.refuseAttachAccessory === true) {
      return json({ error: "kit link refused" }, 409);
    }
    const body = (await request.json()) as {
      accessory_item_id: number;
      packed_inside_parent: boolean;
      quantity_required: number;
      required_in_kit: boolean;
    };
    const link = { ...body, parent_item_id: parentId };
    // single-assignment-ignore: test fake records attached kit link
    kitLinks.push(link);
    return json({ accessory: link }, 201);
  };

  const fixedPageOrNull = (
    request: Request,
    pathname: string,
  ): Promise<Response | null> => {
    const page =
      pathname === "/api/admin/site-pages/home"
        ? "home"
        : pathname === "/api/admin/site-pages/listings"
          ? "listings"
          : null;
    return page === null
      ? Promise.resolve(null)
      : fixedPageRoute(request, page);
  };

  const rosterRoute = (
    _request: Request,
    pathname: string,
  ): Promise<Response | null> => {
    const roster = pathname.match(/^\/api\/admin\/listings\/(\d+)\/attendees$/);
    return Promise.resolve(
      roster === null
        ? null
        : json({
            attendees: rows.attendee.filter(
              (attendee) => attendee.listing_id === Number(roster[1]),
            ),
          }),
    );
  };

  const listingLinkRoute = async (
    request: Request,
    pathname: string,
  ): Promise<Response | null> => {
    const match = pathname.match(
      /^\/api\/admin\/stock-items\/(\d+)\/listings$/,
    );
    if (match === null) return null;
    const itemId = Number(match[1]);
    if (request.method === "GET") {
      return json({
        listings: listingLinks.filter((link) => link.stock_item_id === itemId),
      });
    }
    if (options.refuseAttachListing === true) {
      return json({ error: "listing link refused" }, 409);
    }
    const body = (await request.json()) as {
      listing_id: number;
      quantity_required: number;
    };
    const link = { ...body, stock_item_id: itemId };
    // single-assignment-ignore: test fake records attached listing link
    listingLinks.push(link);
    return json({ listing: link }, 201);
  };

  const attributeOptionRoute = async (
    request: Request,
    pathname: string,
  ): Promise<Response | null> => {
    const match = pathname.match(/^\/api\/admin\/attributes\/(\d+)\/options$/);
    if (match === null) return null;
    const attribute = requiredMapValue(
      new Map(rows.attribute.map((entry) => [entry.id, entry])),
      Number(match[1]),
    );
    const { text } = (await request.json()) as { text: string };
    // single-assignment-ignore: test fake appends the created attribute option
    (attribute.options as { id: number; text: string }[]).push({
      id: takeId(),
      text,
    });
    return json({ attribute }, 201);
  };

  const specialApiRoutes = [
    fixedPageOrNull,
    attributeOptionRoute,
    updateRowRoute,
    transitionRoute,
    accessoryRoute,
    listingLinkRoute,
    rosterRoute,
  ];

  const apiRoute = async (
    request: Request,
    pathname: string,
  ): Promise<Response> => {
    for (const handler of specialApiRoutes) {
      const matched = await handler(request, pathname);
      if (matched !== null) return matched;
    }
    const route = requiredMapValue(
      new Map(Object.entries(API_ROUTES)),
      pathname,
    );
    return request.method === "GET" && route.list !== undefined
      ? json(route.list())
      : await create(route.kind, request);
  };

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

  const send: Send = async (request) => {
    const { pathname } = new URL(request.url);
    // single-assignment-ignore: test fake keeps its request log
    calls.push(`${request.method} ${pathname}`);
    if (pathname === "/setup/") return setup();
    if (pathname === "/admin/") return loginPage();
    if (pathname === "/admin/login") {
      return options.loginRefused
        ? redirect("/admin/login?flash=x")
        : redirect("/admin?flash=y");
    }
    if (pathname.endsWith("/items")) {
      return await pageItemRoute(request, pathname);
    }
    return pathname.startsWith("/admin/features/")
      ? await featureRoute(request, pathname)
      : await apiRoute(request, pathname);
  };

  return {
    attendees: rows.attendee,
    attributes: rows.attribute,
    calls,
    categories: rows.category,
    features,
    groups: rows.group,
    get homeContent(): string {
      return state.homeContent;
    },
    images: rows.image,
    items: rows.item,
    kitLinks,
    listingLinks,
    listings: rows.listing,
    listingsPage,
    locations: rows.location,
    pageItems,
    pages: rows.page,
    reviews: rows.review,
    send,
    transitions,
  };
};
