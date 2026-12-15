// effects: pure
export const CREDENTIAL_HEADERS = [
  "Cookie",
  "Authorization",
  "Proxy-Authorization",
];
export const PUBLIC_PAGE_HEADERS = ["Accept-Language", ...CREDENTIAL_HEADERS];
export const ORIGIN_CACHE_HEADER = "X-Tickets-Origin-Cache";
export const PRIVATE_NO_STORE = "private, no-store";
const IMMUTABLE = "max-age=31536000, immutable";
export const PUBLIC_IMMUTABLE = `public, ${IMMUTABLE}`;
export const PRIVATE_IMMUTABLE = `private, ${IMMUTABLE}`;

export const hasCredentials = (request: Request): boolean =>
  CREDENTIAL_HEADERS.some((name) => request.headers.has(name));
