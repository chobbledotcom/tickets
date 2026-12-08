import { requiredMapValue } from "#fp";
import type { Send } from "#scripts/preview/site-client.ts";

export type FakeSeedOptions = {
  /** The status of each setup page request, in order. The last one repeats. */
  setupAnswers?: number[];
  loginRefused?: boolean;
  /** Answer this many settings reads with the update page. */
  updateModeFirst?: number;
  /** Answer this many feature page reads with the update page text. */
  updateTextFirst?: number;
  /** Refuse the form that turns on this feature. */
  refuseFeature?: string;
  /** Show this feature as in use, so its page offers no switch. */
  inUseFeature?: string;
  /** Refuse the create call for this resource. */
  refuseCreate?: "attendee" | "group" | "listing" | "page" | "review";
  /** Answer a review create without the group link. */
  dropReviewGroupLink?: boolean;
  /** Refuse the page item form. */
  refusePageItem?: boolean;
};

type AnyRow = Record<string, unknown> & { id: number; name: string };

const TOKEN = "t1";
const FORM_TOKEN = `<input type="hidden" name="csrfToken" value="${TOKEN}">`;

const page = (html: string, status = 200): Response =>
  new Response(html, { headers: { "content-type": "text/html" }, status });

const json = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" },
    status,
  });

const redirect = (location: string): Response =>
  new Response("", { headers: { location }, status: 302 });

/** A site that answers the login, feature forms, and the three admin API
 * resources that the first preview seed slice uses. */
export const fakeSeedSite = (options: FakeSeedOptions = {}) => {
  const calls: string[] = [];
  const features = new Set<string>();
  const groups: AnyRow[] = [];
  const listings: AnyRow[] = [];
  const pages: AnyRow[] = [];
  const attendees: AnyRow[] = [];
  const reviews: AnyRow[] = [];
  const pageItems: { listingId: number; pageId: number }[] = [];
  // single-assignment-ignore: test fake assigns ids
  let nextId = 1;
  // single-assignment-ignore: test fake counts setup answers
  let setupRequests = 0;
  // single-assignment-ignore: test fake counts update reads
  let updateMode = options.updateModeFirst ?? 0;
  // single-assignment-ignore: test fake counts update page reads
  let updateText = options.updateTextFirst ?? 0;

  const featurePage = (slug: string): Response =>
    page(
      slug === options.inUseFeature
        ? '<form method="post" action="/admin/images"></form>'
        : `<form method="post" action="/admin/features/${slug}">${FORM_TOKEN}<input type="radio" name="enabled" value="true" checked></form>`,
    );

  const loginPage = (): Response =>
    page(`<form method="post" action="/admin/login">${FORM_TOKEN}</form>`);

  const setup = (): Response => {
    const answers = options.setupAnswers ?? [302];
    const status = answers[Math.min(setupRequests, answers.length - 1)];
    // single-assignment-ignore: test fake counts setup answers
    setupRequests += 1;
    return status === 302 ? redirect("/admin") : page("not ready", status);
  };

  const saveFeature = async (
    slug: string,
    request: Request,
  ): Promise<Response> => {
    if (updateMode > 0) {
      // single-assignment-ignore: test fake counts update reads
      updateMode -= 1;
      return page("updating", 503);
    }
    const body = new URLSearchParams(await request.text());
    if (body.get("enabled") !== "true" || slug === options.refuseFeature) {
      return page("refused", 400);
    }
    // single-assignment-ignore: test fake records enabled features
    features.add(slug);
    return redirect(`/admin/features/${slug}`);
  };

  const create = async (
    kind: "attendee" | "group" | "listing" | "page" | "review",
    request: Request,
  ): Promise<Response> => {
    if (options.refuseCreate === kind) {
      return json({ error: `${kind} refused` }, 500);
    }
    const body = (await request.json()) as Record<string, unknown>;
    if (kind === "page") {
      const sitePage = {
        // single-assignment-ignore: test fake assigns the next id
        id: nextId++,
        name: body.name as string,
        parent: null,
        slug: body.slug as string,
      };
      // single-assignment-ignore: test fake records the new page
      pages.push(sitePage);
      return json({ page: sitePage }, 201);
    }
    if (kind === "attendee") {
      const [line] = body.lines as { listingId: number }[];
      const attendee = {
        email: body.email as string,
        // single-assignment-ignore: test fake assigns the next id
        id: nextId++,
        listing_id: line!.listingId,
        name: body.name as string,
        quantity: 1,
      };
      // single-assignment-ignore: test fake records the new attendee
      attendees.push(attendee);
      return json({ attendee }, 201);
    }
    if (kind === "group") {
      const group = {
        // single-assignment-ignore: test fake assigns the next id
        id: nextId++,
        is_package: false,
        name: body.name as string,
      };
      // single-assignment-ignore: test fake records the new group
      groups.push(group);
      return json({ group }, 201);
    }
    if (kind === "listing") {
      const listing = {
        group_ids: body.group_ids as number[],
        // single-assignment-ignore: test fake assigns the next id
        id: nextId++,
        name: body.name as string,
        slug: `preview-${nextId}`,
      };
      // single-assignment-ignore: test fake records the new listing
      listings.push(listing);
      return json({ listing }, 201);
    }
    const items = (
      body.items as { item_id: number; item_type: string }[]
    ).filter(
      (item) => !(options.dropReviewGroupLink && item.item_type === "group"),
    );
    const review = {
      date: body.date as string,
      // single-assignment-ignore: test fake assigns the next id
      id: nextId++,
      items,
      name: body.name as string,
      rating: body.rating as number,
      text: body.text as string,
      url: null,
    };
    // single-assignment-ignore: test fake records the new review
    reviews.push(review);
    return json({ review }, 201);
  };

  const loginAnswer = (): Response =>
    options.loginRefused
      ? redirect("/admin/login?flash=x")
      : redirect("/admin?flash=y");

  const featureRoute = async (
    request: Request,
    pathname: string,
  ): Promise<Response> => {
    const slug = pathname.slice("/admin/features/".length);
    if (request.method !== "GET") return await saveFeature(slug, request);
    if (updateText > 0) {
      // single-assignment-ignore: test fake counts update page reads
      updateText -= 1;
      return page("The site is being updated.");
    }
    return featurePage(slug);
  };

  const API_ROUTES: Record<
    string,
    readonly [
      "attendee" | "group" | "listing" | "page" | "review",
      () => unknown,
    ]
  > = {
    "/api/admin/attendees": ["attendee", () => ({ attendees })],
    "/api/admin/groups": ["group", () => ({ groups })],
    "/api/admin/listings": ["listing", () => ({ currency: "GBP", listings })],
    "/api/admin/reviews": ["review", () => ({ reviews })],
    "/api/admin/site-pages": ["page", () => ({ "site-pages": pages })],
  };

  const listingRoster = (pathname: string): Response | null => {
    const found = pathname.match(/^\/api\/admin\/listings\/(\d+)\/attendees$/);
    if (found === null) return null;
    return json({
      attendees: attendees.filter(
        (attendee) => attendee.listing_id === Number(found[1]),
      ),
    });
  };

  const apiRoute = async (
    request: Request,
    pathname: string,
  ): Promise<Response> => {
    const roster = listingRoster(pathname);
    if (roster !== null) return roster;
    const [kind, list] = requiredMapValue(
      new Map(Object.entries(API_ROUTES)),
      pathname,
    );
    return request.method === "GET"
      ? json(list())
      : await create(kind, request);
  };

  const pageItemRoute = async (
    request: Request,
    pathname: string,
  ): Promise<Response> => {
    const found = pathname.match(/^\/admin\/site\/pages\/(\d+)\/items$/);
    if (found === null) return page("not found", 404);
    const pageId = Number(found[1]);
    if (request.method === "GET") {
      const itemForms = pageItems
        .filter((item) => item.pageId === pageId)
        .map(
          (item) =>
            `<form method="post" action="/admin/site/pages/${pageId}/items/listing/${item.listingId}/remove">${FORM_TOKEN}</form>`,
        )
        .join("");
      const addForm = `<form method="post" action="/admin/site/pages/${pageId}/items">${FORM_TOKEN}<input type="hidden" name="itemType" value="listing"><input type="hidden" name="itemId" value="${listings[0]?.id ?? 0}"></form>`;
      return page(itemForms + addForm);
    }
    if (options.refusePageItem === true) return page("refused", 400);
    const body = new URLSearchParams(await request.text());
    const listingId = Number(body.get("itemId"));
    if (
      body.get("itemType") === "listing" &&
      !pageItems.some(
        (item) => item.pageId === pageId && item.listingId === listingId,
      )
    ) {
      // single-assignment-ignore: test fake records the new page item
      pageItems.push({ listingId, pageId });
    }
    return redirect(`/admin/site/pages/${pageId}/items`);
  };

  const send: Send = async (request) => {
    const { pathname } = new URL(request.url);
    // single-assignment-ignore: test fake keeps its request log
    calls.push(`${request.method} ${pathname}`);
    if (pathname === "/setup/") return setup();
    if (pathname === "/admin/") return loginPage();
    if (pathname === "/admin/login") return loginAnswer();
    if (pathname.startsWith("/admin/site/pages/")) {
      return await pageItemRoute(request, pathname);
    }
    return pathname.startsWith("/admin/features/")
      ? await featureRoute(request, pathname)
      : await apiRoute(request, pathname);
  };

  return {
    attendees,
    calls,
    features,
    groups,
    listings,
    pageItems,
    pages,
    reviews,
    send,
  };
};
