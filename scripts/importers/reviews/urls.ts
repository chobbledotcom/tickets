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

const facebookUrl = (text: string | null): URL | null => {
  const url = httpsUrl(text);
  return url !== null &&
    /^(?:(?:www|m|web)\.)?facebook\.com$/.test(url.hostname)
    ? url
    : null;
};

export const googleCollection = (placeId: string): string | null =>
  /^[\w-]+$/.test(placeId)
    ? `https://www.google.com/maps/place/?q=place_id:${placeId}`
    : null;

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
