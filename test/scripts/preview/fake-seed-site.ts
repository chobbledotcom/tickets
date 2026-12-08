import { requiredMapValue } from "#fp";
import {
  PREVIEW_ATTENDEES,
  PREVIEW_IMAGES,
  PREVIEW_REVIEWS,
} from "#scripts/preview/fixtures.ts";
import type { Send } from "#scripts/preview/site-client.ts";
import { ADMIN_FEATURES } from "#shared/admin-features.ts";
import { FORM_TOKEN, htmlPage, loginPage, redirect } from "./fake-site.ts";

/** Build the expected seed report lines for a fresh or repeat run. */
export const seedLines = (
  mode: "created" | "kept",
  overrides: Partial<{
    images: readonly string[];
    listingText: string;
    pageText: string;
  }> = {},
): string[] => {
  const created = mode === "created";
  return [
    `Enabled all ${ADMIN_FEATURES.length} features.`,
    created ? "Group created." : "Group kept.",
    created ? "Listing created in the group." : "Listing kept.",
    overrides.listingText ??
      (created ? "Listing text set." : "Listing text kept."),
    created ? "About page created." : "About page kept.",
    overrides.pageText ??
      (created ? "About page text set." : "About page text kept."),
    created ? "Home page text set." : "Home page text kept.",
    created
      ? "Listing linked to the about page."
      : "Listing already linked to the about page.",
    ...(overrides.images ??
      PREVIEW_IMAGES.map(({ body }) =>
        created ? `Image ${body.name} linked.` : `Image ${body.name} kept.`,
      )),
    ...PREVIEW_ATTENDEES.map((person) => `Customer ${person.name} ${mode}.`),
    ...PREVIEW_REVIEWS.map((review) =>
      created
        ? `Review ${review.name} created with both links.`
        : `Review ${review.name} kept.`,
    ),
  ];
};

export type ResourceKind =
  | "attendee"
  | "group"
  | "image"
  | "listing"
  | "page"
  | "review";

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
  /** Refuse the update call for this resource. */
  refuseUpdate?: "image" | "listing" | "page";
  /** Answer a review create without the group link. */
  dropReviewGroupLink?: boolean;
  /** Refuse the page item form. */
  refusePageItem?: boolean;
  /** Refuse the home page read. */
  refuseHomeRead?: boolean;
  /** Refuse the home page write. */
  refuseHomeWrite?: boolean;
};

type AnyRow = Record<string, unknown> & { id: number; name: string };
type JsonBody = Record<string, unknown>;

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
    group: [],
    image: [],
    listing: [],
    page: [],
    review: [],
  };
  const pageItems: { listingId: number; pageId: number }[] = [];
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

  const buildRow: Record<ResourceKind, (id: number, body: JsonBody) => AnyRow> =
    {
      attendee: (id, body) => {
        const [line] = body.lines as { listingId: number }[];
        return {
          email: body.email as string,
          id,
          listing_id: line!.listingId,
          name: body.name as string,
          quantity: 1,
        };
      },
      group: (id, body) => ({
        id,
        is_package: false,
        name: body.name as string,
      }),
      image: (id, body) => ({
        alt_text: body.alt_text as string,
        id,
        items: [],
        name: body.name as string,
        thumb_url: "https://images.example/thumb.png",
        url: "https://images.example/image.png",
      }),
      listing: (id, body) => ({
        description: body.description as string,
        group_ids: body.group_ids as number[],
        id,
        location: body.location as string,
        name: body.name as string,
        slug: `preview-${id}`,
      }),
      page: (id, body) => ({
        content: body.content as string,
        id,
        name: body.name as string,
        parent: null,
        slug: body.slug as string,
      }),
      review: (id, body) => ({
        date: body.date as string,
        id,
        items: (body.items as { item_id: number; item_type: string }[]).filter(
          (item) =>
            !(options.dropReviewGroupLink && item.item_type === "group"),
        ),
        name: body.name as string,
        rating: body.rating as number,
        text: body.text as string,
        url: null,
      }),
    };

  const API_ROUTES: Record<
    string,
    { kind: ResourceKind; list?: () => unknown }
  > = {
    "/api/admin/attendees": { kind: "attendee" },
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

  const homeRoute = async (request: Request): Promise<Response> => {
    if (options.refuseHomeRead === true) {
      return json({ error: "home refused" }, 500);
    }
    if (request.method === "PUT") {
      if (options.refuseHomeWrite === true) {
        return json({ error: "home refused" }, 500);
      }
      const body = (await request.json()) as { content: string };
      // single-assignment-ignore: test fake stores home page text
      state.homeContent = body.content;
    }
    return json({ page: { content: state.homeContent, name: "home" } });
  };

  const updateRowRoute = async (
    request: Request,
    pathname: string,
  ): Promise<Response | null> => {
    const match = pathname.match(
      /^(\/api\/admin\/(?:images|listings|site-pages))\/(\d+)$/,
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

  const apiRoute = async (
    request: Request,
    pathname: string,
  ): Promise<Response> => {
    if (pathname === "/api/admin/site-pages/home") {
      return await homeRoute(request);
    }
    const updated = await updateRowRoute(request, pathname);
    if (updated !== null) return updated;
    const roster = pathname.match(/^\/api\/admin\/listings\/(\d+)\/attendees$/);
    if (roster !== null) {
      return json({
        attendees: rows.attendee.filter(
          (attendee) => attendee.listing_id === Number(roster[1]),
        ),
      });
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
    calls,
    features,
    groups: rows.group,
    get homeContent(): string {
      return state.homeContent;
    },
    images: rows.image,
    listings: rows.listing,
    pageItems,
    pages: rows.page,
    reviews: rows.review,
    send,
  };
};
