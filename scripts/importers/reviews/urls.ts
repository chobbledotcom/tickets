const httpsUrl = (text: string | null): URL | null => {
  if (text === null) return null;
  const url = URL.parse(text);
  return url?.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port
    ? url
    : null;
};

export const googleCollection = (placeId: string): string | null =>
  /^[\w-]+$/.test(placeId)
    ? `https://www.google.com/maps/place/?q=place_id:${placeId}`
    : null;

export const googlePermalink = (text: string | null): string | null => {
  const url = httpsUrl(text);
  if (url === null || !/^(?:www\.|maps\.)?google\.com$/.test(url.hostname)) {
    return null;
  }
  const path = url.pathname;
  return /^\/maps\/reviews\/[^/]/.test(path) ||
    (path === "/local/reviews" && Boolean(url.searchParams.get("reviewid")))
    ? url.href
    : null;
};

const facebookUrl = (text: string | null): URL | null => {
  const url = httpsUrl(text);
  return url !== null &&
    /^(?:(?:www|m|web)\.)?facebook\.com$/.test(url.hostname)
    ? url
    : null;
};

const NUMERIC_ID = /^[1-9]\d*$/;
const FACEBOOK_POST_ID = /^(?:[1-9]\d*|pfbid[A-Za-z0-9]+)$/;
const PAGE_PATH = /^\/(?:[A-Za-z0-9._-]+|pages\/[A-Za-z0-9._-]+\/[1-9]\d*)$/;
const PAGE_UNSUPPORTED = /^\/(?:permalink\.php|story\.php|reviews|posts)$/i;

export const facebookCollection = (page: string): string | null => {
  const url = facebookUrl(page);
  if (url === null) return null;
  const path = url.pathname.replace(/\/+$/, "").replace(/\/reviews$/i, "");
  if (path.toLowerCase() === "/profile.php") {
    const id = url.searchParams.get("id") ?? "";
    return NUMERIC_ID.test(id)
      ? `https://www.facebook.com/profile.php?id=${id}&sk=reviews`
      : null;
  }
  return PAGE_PATH.test(path) && !PAGE_UNSUPPORTED.test(path)
    ? `https://www.facebook.com${path}/reviews/`
    : null;
};

type FacebookPermalink = { readonly id: string; readonly url: string | null };
const FACEBOOK_POST_PATH = /^\/(?:[^/]+\/)?(?:posts|reviews)\/([^/]+)\/?$/i;

export const facebookPermalink = (
  text: string | null,
): FacebookPermalink | null => {
  const url = facebookUrl(text);
  if (url === null) return null;
  const urlId = FACEBOOK_POST_PATH.exec(url.pathname)?.[1] ?? "";
  if (FACEBOOK_POST_ID.test(urlId)) {
    return {
      id: urlId,
      url: `https://www.facebook.com${url.pathname.replace(/\/$/, "")}`,
    };
  }
  if (!/^\/(?:permalink|story)\.php$/i.test(url.pathname)) return null;
  const storyId = url.searchParams.get("story_fbid") ?? "";
  const pageId = url.searchParams.get("id") ?? "";
  if (!FACEBOOK_POST_ID.test(storyId)) return null;
  // A story ID can identify the review even when the URL needs a missing page ID.
  return {
    id: storyId,
    url: NUMERIC_ID.test(pageId)
      ? `https://www.facebook.com${url.pathname}?story_fbid=${storyId}&id=${pageId}`
      : null,
  };
};

const ETSY_HANDLE = /^[a-z0-9]+$/i;
const ETSY_SHOP_PATH = /^\/(?:[a-z]{2}\/)?shop\/([a-z0-9]+)(?:\/reviews)?\/?$/i;
const ETSY_SHOP_SUBDOMAIN = /^([a-z0-9]+)\.etsy\.com$/;
const ETSY_REVIEW_PATH = /^\/(?:[a-z]{2}\/)?shop\/[^/]+\/reviews\/?$/i;
const ETSY_REVIEW_ID = /^[1-9]\d*$/;

const etsyUrl = (text: string): URL | null => {
  const url = URL.parse(text);
  if (url === null) return null;
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.username || url.password || url.port) return null;
  if (url.hostname !== "etsy.com" && !url.hostname.endsWith(".etsy.com")) {
    return null;
  }
  return url;
};

/** The shop handle from a bare name or a supported Etsy shop address. */
export const etsyShopName = (input: string): string | null => {
  if (ETSY_HANDLE.test(input)) return input.toLowerCase();
  const url = etsyUrl(input);
  if (url === null) return null;
  if (url.hostname === "etsy.com" || url.hostname === "www.etsy.com") {
    return ETSY_SHOP_PATH.exec(url.pathname)?.[1]?.toLowerCase() ?? null;
  }
  if (!/^\/(?:reviews\/?)?$/.test(url.pathname)) return null;
  return ETSY_SHOP_SUBDOMAIN.exec(url.hostname)?.[1]?.toLowerCase() ?? null;
};

/** The stable collection address that a source records for one shop. */
export const etsyCollection = (input: string): string | null => {
  const shop = etsyShopName(input);
  return shop === null ? null : `https://www.etsy.com/shop/${shop}/reviews`;
};

/** The review id in an Etsy collection address, if the address names one. */
export const etsyReviewId = (input: string): string | null => {
  const url = etsyUrl(input);
  if (
    url === null ||
    !ETSY_REVIEW_PATH.test(url.pathname) ||
    !url.hash.startsWith("#review-")
  ) {
    return null;
  }
  const reviewId = url.hash.slice("#review-".length);
  return ETSY_REVIEW_ID.test(reviewId) ? reviewId : null;
};

/** The public address of one Etsy review. */
export const etsyReviewUrl = (shopName: string, reviewId: string): string =>
  new URL(
    `/shop/${shopName}/reviews#review-${reviewId}`,
    "https://www.etsy.com",
  ).href;
