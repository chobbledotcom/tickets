// effects: pure
/**
 * SSRF guard for admin-supplied URLs that the server fetches itself.
 *
 * Safe URLs must be absolute https:// URLs with a real domain name. IP
 * literals, localhost-style names, and internal/private hostnames are all
 * rejected. This is hostname-based and best-effort. It does not resolve DNS,
 * so it does not defend against DNS rebinding. It blocks the obvious "fetch
 * an internal service" cases and forces TLS.
 */

import { endsWithAny } from "#fp-strings";

/** Internal hostname suffixes/names that must never be fetched server-side. */
const isInternalHostname = (h: string): boolean =>
  h === "localhost" ||
  h === "local" ||
  endsWithAny([".localhost", ".local", ".internal"])(h);

/** True when the host is an IPv4 or IPv6 literal rather than a real domain. */
const isIpLiteral = (host: string): boolean => {
  const h =
    host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  if (h.includes(":")) return true;
  return /^(\d{1,3}\.){3}\d{1,3}$/.test(h);
};

/** True when a hostname is a public-looking domain name. */
const isDomainHostname = (host: string): boolean =>
  host.includes(".") && !host.endsWith(".");

/**
 * True when `raw` is a safe URL for the server to fetch. It must be a
 * syntactically valid https:// URL whose host is a real domain name and not
 * internal/private.
 */
export const isSafeServerFetchUrl = (raw: string): boolean => {
  if (!URL.canParse(raw)) return false;

  const url = new URL(raw);
  const host = url.hostname.toLowerCase();
  return (
    url.protocol === "https:" &&
    !isInternalHostname(host) &&
    !isIpLiteral(host) &&
    isDomainHostname(host)
  );
};

/**
 * Validate a user-supplied URL and return the provided message when it is not
 * safe for server-side fetching.
 */
export const validateSafeServerFetchUrl = (
  raw: string | undefined,
  message: string,
): string | null => (raw && !isSafeServerFetchUrl(raw) ? message : null);

/** A control character (C0 or DEL) in an address is never a real page. It is
 *  invisible in a Location header, and an attacker can use it to inject a
 *  header. */
export const hasControlCharacter = (text: string): boolean =>
  [...text].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x1f || code === 0x7f;
  });

/** True when a decoded path holds a shape that escapes the site. The shapes
 *  are a protocol-relative address (`//`), a backslash (browsers read it as a
 *  slash), and a climb (`..`). */
export const hasPathEscapeShape = (decodedPath: string): boolean =>
  decodedPath.includes("//") ||
  decodedPath.includes("\\") ||
  decodedPath.split("/").includes("..");

/** True when `path` is `prefix` or a path under it. `/admin` holds `/admin`
 *  and `/admin/x`, and does not hold `/administration`. */
export const isPathUnder = (path: string, prefix: string): boolean =>
  path === prefix || path.startsWith(`${prefix}/`);

const LOCAL_BASE = "http://localhost";

/** Parse a site-local destination (path, query, and hash), or return null.
 *  Rejects absent, unparseable, foreign-origin, control-character, and
 *  protocol-relative values. */
export const localDestinationUrlOrNull = (
  raw: string | null | undefined,
): URL | null => {
  if (!raw || hasControlCharacter(raw)) return null;
  if (!URL.canParse(raw, LOCAL_BASE)) return null;
  const parsed = new URL(raw, LOCAL_BASE);
  if (parsed.origin !== LOCAL_BASE || parsed.pathname.startsWith("//")) {
    return null;
  }
  return parsed;
};

/** Format a parsed site-local destination without its synthetic origin. */
export const localDestinationPath = (url: URL): string =>
  `${url.pathname}${url.search}${url.hash}`;

/** Resolve an optional site-local destination, falling back when absent or
 *  unsafe. */
export const localDestinationOr = (
  raw: string | null | undefined,
  fallback: string,
): string => {
  const parsed = localDestinationUrlOrNull(raw);
  return parsed ? localDestinationPath(parsed) : fallback;
};

/** Decode percent-escapes, or return null when the input holds a malformed
 *  escape sequence. */
export const decodeUriComponentOrNull = (text: string): string | null => {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
};
