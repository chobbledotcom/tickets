// effects: pure
/**
 * The `[embed:<url>:<aspectRatio>]` markdown shortcode, per-provider Valibot
 * URL schemas, and modal picker constants.
 *
 * Each provider carries a permissive HTTPS URL schema and default aspect ratio.
 * Selecting "other" accepts any HTTPS URL with an explicit `x/y` aspect ratio.
 */

import type { TokenizerAndRendererExtension } from "marked";
import * as v from "valibot";
import { escapeHtml } from "#jsx/escape-html.ts";
import {
  blockShortcodeExtension,
  formatShortcode,
} from "#shared/booking-embed.ts";

/** Supported embed providers in modal select order. */
export const MEDIA_EMBED_PROVIDERS = [
  "youtube",
  "vimeo",
  "soundcloud",
  "bandcamp",
  "spotify",
  "other",
] as const;

export type MediaEmbedProvider = (typeof MEDIA_EMBED_PROVIDERS)[number];

/** Default aspect ratio used for each named provider. */
export const DEFAULT_ASPECT_RATIOS: Record<
  Exclude<MediaEmbedProvider, "other">,
  string
> = {
  bandcamp: "1/1",
  soundcloud: "16/9",
  spotify: "16/9",
  vimeo: "16/9",
  youtube: "16/9",
};

const ASPECT_RATIO_EXACT = /^([1-9]\d{0,3})\/([1-9]\d{0,3})$/;

/** Strict `x/y` positive-integer aspect ratio schema (for example `16/9`). */
export const AspectRatioSchema = v.pipe(
  v.string(),
  v.trim(),
  v.regex(ASPECT_RATIO_EXACT, "Enter an aspect ratio like 16/9"),
);

const parseHttpsUrl = (raw: string): URL | null => {
  if (!URL.canParse(raw)) return null;
  const parsed = new URL(raw);
  return parsed.protocol === "https:" ? parsed : null;
};

const hostIs = (host: string, allowed: readonly string[]): boolean =>
  allowed.includes(host.toLowerCase());

const providerUrlSchema = (matches: (url: URL) => boolean, message: string) =>
  v.pipe(
    v.string(),
    v.trim(),
    v.check((value) => {
      const parsed = parseHttpsUrl(value);
      return parsed !== null && !/[\s\]"<>]/.test(value) && matches(parsed);
    }, message),
  );

const hostsUrlSchema = (allowed: readonly string[], message: string) =>
  providerUrlSchema((url) => hostIs(url.hostname, allowed), message);

const SOUNDCLOUD_HOSTS = [
  "soundcloud.com",
  "www.soundcloud.com",
  "w.soundcloud.com",
] as const;

const SPOTIFY_HOSTS = ["open.spotify.com", "play.spotify.com"] as const;

const VIMEO_HOSTS = ["vimeo.com", "www.vimeo.com", "player.vimeo.com"] as const;

const YOUTUBE_HOSTS = [
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be",
  "youtube-nocookie.com",
  "www.youtube-nocookie.com",
] as const;

/** Valibot URL schemas for each supported embed provider. */
export const EMBED_URL_SCHEMAS = {
  bandcamp: providerUrlSchema(
    (url) =>
      url.hostname.toLowerCase() === "bandcamp.com" ||
      url.hostname.toLowerCase().endsWith(".bandcamp.com"),
    "Enter a valid Bandcamp HTTPS URL",
  ),
  other: providerUrlSchema(() => true, "Enter a valid HTTPS embed URL"),
  soundcloud: hostsUrlSchema(
    SOUNDCLOUD_HOSTS,
    "Enter a valid SoundCloud HTTPS URL",
  ),
  spotify: hostsUrlSchema(SPOTIFY_HOSTS, "Enter a valid Spotify HTTPS URL"),
  vimeo: hostsUrlSchema(VIMEO_HOSTS, "Enter a valid Vimeo HTTPS URL"),
  youtube: hostsUrlSchema(YOUTUBE_HOSTS, "Enter a valid YouTube HTTPS URL"),
} as const;

const normalizeYouTubeUrl = (url: URL): string => {
  const host = url.hostname.toLowerCase();
  if (host === "youtu.be") {
    const id = url.pathname.slice(1).split("/")[0];
    return id ? `https://www.youtube.com/embed/${id}` : url.toString();
  }
  if (url.pathname === "/watch") {
    const id = url.searchParams.get("v");
    return id ? `https://www.youtube.com/embed/${id}` : url.toString();
  }
  const clip = /^\/(?:shorts|live)\/([^/]+)/.exec(url.pathname)?.[1];
  return clip ? `https://www.youtube.com/embed/${clip}` : url.toString();
};

const normalizeVimeoUrl = (url: URL): string => {
  if (url.hostname.toLowerCase() === "player.vimeo.com") return url.toString();
  const id = /^\/(\d+)/.exec(url.pathname)?.[1];
  return id ? `https://player.vimeo.com/video/${id}` : url.toString();
};

const normalizeSpotifyUrl = (url: URL): string => {
  const match = /^\/(track|album|playlist|episode|show)\/([^/]+)/.exec(
    url.pathname,
  );
  return match
    ? `https://open.spotify.com/embed/${match[1]}/${match[2]}`
    : url.toString();
};

const normalizeSoundCloudUrl = (url: URL): string =>
  url.hostname.toLowerCase() === "w.soundcloud.com"
    ? url.toString()
    : `https://w.soundcloud.com/player/?url=${encodeURIComponent(url.toString())}`;

const URL_NORMALIZERS: readonly (readonly [
  readonly string[],
  (url: URL) => string,
])[] = [
  [YOUTUBE_HOSTS, normalizeYouTubeUrl],
  [VIMEO_HOSTS, normalizeVimeoUrl],
  [SPOTIFY_HOSTS, normalizeSpotifyUrl],
  [SOUNDCLOUD_HOSTS, normalizeSoundCloudUrl],
];

/** Normalize known provider watch or share URLs into embeddable iframe URLs. */
const normalizeEmbedUrl = (raw: string): string => {
  const url = new URL(raw);
  const entry = URL_NORMALIZERS.find(([hosts]) => hostIs(url.hostname, hosts));
  return entry ? entry[1](url) : url.toString();
};

export type MediaEmbedValidation =
  | { ok: true; aspectRatio: string; url: string }
  | { ok: false; error: string };

/** Validate modal form input for one media embed and normalize its URL. */
export const validateMediaEmbed = (input: {
  aspectRatio: string;
  provider: MediaEmbedProvider;
  url: string;
}): MediaEmbedValidation => {
  const urlResult = v.safeParse(EMBED_URL_SCHEMAS[input.provider], input.url);
  if (!urlResult.success) {
    return { error: urlResult.issues[0].message, ok: false };
  }
  const ratio =
    input.provider === "other"
      ? v.safeParse(AspectRatioSchema, input.aspectRatio)
      : {
          output: DEFAULT_ASPECT_RATIOS[input.provider],
          success: true as const,
        };
  if (!ratio.success) {
    return { error: ratio.issues[0].message, ok: false };
  }
  return {
    aspectRatio: ratio.output,
    ok: true,
    url: normalizeEmbedUrl(urlResult.output),
  };
};

export interface MediaEmbedTarget {
  aspectRatio: string;
  url: string;
}

const SHORTCODE_EXACT =
  /^\[embed:(https:\/\/[^\s\]"<>]+):([1-9]\d{0,3}\/[1-9]\d{0,3})\]$/;

const SHORTCODE_BLOCK =
  /^\[embed:(https:\/\/[^\s\]"<>]+):([1-9]\d{0,3}\/[1-9]\d{0,3})\][ \t]*(?:\r?\n|$)/;

/** Format one media embed shortcode. */
export const mediaEmbedShortcode = ({
  aspectRatio,
  url,
}: MediaEmbedTarget): string => formatShortcode("embed", url, aspectRatio);

const targetFromMatch = (
  match: RegExpExecArray | null,
): MediaEmbedTarget | undefined => {
  const url = match?.[1];
  const aspectRatio = match?.[2];
  if (url === undefined || aspectRatio === undefined) return;
  if (!v.safeParse(EMBED_URL_SCHEMAS.other, url).success) return;
  return { aspectRatio, url };
};

/** Parse a standalone `[embed:<url>:<aspectRatio>]` shortcode, or undefined. */
export const parseMediaEmbedShortcode = (
  text: string,
): MediaEmbedTarget | undefined =>
  targetFromMatch(SHORTCODE_EXACT.exec(text.trim()));

/** Render one responsive media embed iframe wrapper. */
export const renderMediaEmbedIframe = (
  target: MediaEmbedTarget,
  title: string,
): string =>
  `<div class="media-embed" data-aspect-ratio="${target.aspectRatio}" data-media-embed><iframe allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen" allowfullscreen loading="lazy" referrerpolicy="strict-origin-when-cross-origin" src="${escapeHtml(target.url)}" title="${escapeHtml(title)}"></iframe></div>\n`;

/** Marked block extension that expands standalone `[embed:<url>:<ratio>]` lines
 * into responsive media iframes and records each origin for CSP `frame-src`. */
export const mediaEmbedExtension = (
  title: () => string,
  onOrigin: (origin: string) => void,
): TokenizerAndRendererExtension =>
  blockShortcodeExtension({
    block: SHORTCODE_BLOCK,
    name: "mediaEmbed",
    parse: (match) => {
      const target = targetFromMatch(match);
      return target === undefined ? undefined : { ...target };
    },
    prefix: "embed",
    render: (token) => {
      const url = normalizeEmbedUrl(String(token.url));
      const aspectRatio = String(token.aspectRatio);
      onOrigin(new URL(url).origin);
      return renderMediaEmbedIframe({ aspectRatio, url }, title());
    },
  });

/** The id of the `<template>` that holds the media embed modal form. */
export const MEDIA_EMBED_PICKER_ID = "md-media-embed-picker";

/** The `data-copy` name of the media embed modal's title. */
export const MEDIA_EMBED_TITLE_COPY = "title";
