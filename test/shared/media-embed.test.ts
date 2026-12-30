import { expect } from "@std/expect";
import { describe, it } from "@std/testing/bdd";
import { renderMarkdown, renderPageMarkdown } from "#shared/markdown/index.ts";
import {
  mediaEmbedShortcode,
  parseMediaEmbedShortcode,
  validateMediaEmbed,
} from "#shared/media-embed.ts";
import {
  getEmbedFrameOrigins,
  withRequestStore,
} from "#shared/request-context.ts";
import { withRequestContext } from "#test-utils/request-context.ts";

describe("media embed shortcode and validation", () => {
  it("validates and normalizes each provider's embed URLs", () => {
    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "youtube",
        url: "https://youtu.be/dQw4w9WgXcQ",
      }),
    ).toEqual({
      aspectRatio: "16/9",
      ok: true,
      url: "https://www.youtube.com/embed/dQw4w9WgXcQ",
    });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "youtube",
        url: "https://www.youtube.com/watch?v=abc123",
      }),
    ).toEqual({
      aspectRatio: "16/9",
      ok: true,
      url: "https://www.youtube.com/embed/abc123",
    });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "youtube",
        url: "https://www.youtube.com/shorts/xyz789",
      }),
    ).toEqual({
      aspectRatio: "16/9",
      ok: true,
      url: "https://www.youtube.com/embed/xyz789",
    });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "youtube",
        url: "https://www.youtube-nocookie.com/embed/keep123",
      }),
    ).toEqual({
      aspectRatio: "16/9",
      ok: true,
      url: "https://www.youtube-nocookie.com/embed/keep123",
    });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "youtube",
        url: "https://youtu.be/",
      }),
    ).toEqual({
      aspectRatio: "16/9",
      ok: true,
      url: "https://youtu.be/",
    });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "youtube",
        url: "https://www.youtube.com/watch",
      }),
    ).toEqual({
      aspectRatio: "16/9",
      ok: true,
      url: "https://www.youtube.com/watch",
    });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "vimeo",
        url: "https://vimeo.com/123456789",
      }),
    ).toEqual({
      aspectRatio: "16/9",
      ok: true,
      url: "https://player.vimeo.com/video/123456789",
    });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "vimeo",
        url: "https://player.vimeo.com/video/123456789",
      }),
    ).toEqual({
      aspectRatio: "16/9",
      ok: true,
      url: "https://player.vimeo.com/video/123456789",
    });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "vimeo",
        url: "https://vimeo.com/channels/staffpicks",
      }),
    ).toEqual({
      aspectRatio: "16/9",
      ok: true,
      url: "https://vimeo.com/channels/staffpicks",
    });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "soundcloud",
        url: "https://soundcloud.com/artist/track",
      }),
    ).toEqual({
      aspectRatio: "16/9",
      ok: true,
      url: "https://w.soundcloud.com/player/?url=https%3A%2F%2Fsoundcloud.com%2Fartist%2Ftrack",
    });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "soundcloud",
        url: "https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/1",
      }),
    ).toEqual({
      aspectRatio: "16/9",
      ok: true,
      url: "https://w.soundcloud.com/player/?url=https%3A//api.soundcloud.com/tracks/1",
    });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "bandcamp",
        url: "https://bandcamp.com/EmbeddedPlayer/album=123/",
      }),
    ).toEqual({
      aspectRatio: "1/1",
      ok: true,
      url: "https://bandcamp.com/EmbeddedPlayer/album=123/",
    });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "bandcamp",
        url: "https://myband.bandcamp.com/album/demo",
      }),
    ).toEqual({
      aspectRatio: "1/1",
      ok: true,
      url: "https://myband.bandcamp.com/album/demo",
    });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "spotify",
        url: "https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC",
      }),
    ).toEqual({
      aspectRatio: "16/9",
      ok: true,
      url: "https://open.spotify.com/embed/track/4uLU6hMCjMI75M1A2tKUQC",
    });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "spotify",
        url: "https://open.spotify.com/embed/album/123",
      }),
    ).toEqual({
      aspectRatio: "16/9",
      ok: true,
      url: "https://open.spotify.com/embed/album/123",
    });

    expect(
      validateMediaEmbed({
        aspectRatio: "4/3",
        provider: "other",
        url: "https://example.org/player/1",
      }),
    ).toEqual({
      aspectRatio: "4/3",
      ok: true,
      url: "https://example.org/player/1",
    });
  });

  it("rejects wrong-provider URLs, non-HTTPS URLs, and invalid aspect ratios", () => {
    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "youtube",
        url: "https://vimeo.com/123",
      }),
    ).toEqual({ error: "Enter a valid YouTube HTTPS URL", ok: false });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "youtube",
        url: "http://www.youtube.com/embed/abc",
      }),
    ).toEqual({ error: "Enter a valid YouTube HTTPS URL", ok: false });

    expect(
      validateMediaEmbed({
        aspectRatio: "",
        provider: "other",
        url: "not-a-url",
      }),
    ).toEqual({ error: "Enter a valid HTTPS embed URL", ok: false });

    expect(
      validateMediaEmbed({
        aspectRatio: "0/9",
        provider: "other",
        url: "https://example.org/player/1",
      }),
    ).toEqual({ error: "Enter an aspect ratio like 16/9", ok: false });
  });

  it("formats and parses standalone media embed shortcodes", () => {
    const code = mediaEmbedShortcode({
      aspectRatio: "16/9",
      url: "https://www.youtube.com/embed/abc?rel=0",
    });
    expect(code).toBe("[embed:https://www.youtube.com/embed/abc?rel=0:16/9]");
    expect(parseMediaEmbedShortcode(code)).toEqual({
      aspectRatio: "16/9",
      url: "https://www.youtube.com/embed/abc?rel=0",
    });
    const invalid = [
      "",
      "[embed:http://example.com:16/9]",
      "[embed:https://example.com:0/9]",
      "[embed:https://[bad]:16/9]",
      "inline [embed:https://example.com/a:16/9] text",
    ];
    expect(invalid.map(parseMediaEmbedShortcode)).toEqual(
      invalid.map(() => undefined),
    );
  });

  it("expands media embeds in renderPageMarkdown and records CSP origins", async () => {
    const source =
      "Intro\n\n[embed:https://www.youtube.com/watch?v=c7UTo_5LEYg:16/9]\n\n[embed:https://www.youtube.com/embed/def:16/9]\n\n[embed:https://vimeo.com/42:4/3]";
    const result = await withRequestContext(() => ({
      html: renderPageMarkdown(source),
      origins: getEmbedFrameOrigins(),
    }));
    expect(result.html).toContain(
      '<div class="media-embed" data-aspect-ratio="16/9" data-media-embed><iframe',
    );
    expect(result.html).toContain(
      'src="https://www.youtube.com/embed/c7UTo_5LEYg"',
    );
    expect(result.html).toContain('src="https://player.vimeo.com/video/42"');
    expect(result.html).toContain('data-aspect-ratio="4/3"');
    expect(result.origins).toEqual([
      "https://www.youtube.com",
      "https://player.vimeo.com",
    ]);

    expect(renderMarkdown(source)).not.toContain("<iframe");

    const inIframe = await withRequestContext(() => {
      withRequestStore((store) => {
        Object.assign(store, { iframe: true });
      });
      return renderPageMarkdown(source);
    });
    expect(inIframe).not.toContain("<iframe");
  });

  it("leaves invalid or non-URL media embed blocks literal", () => {
    const html = renderPageMarkdown(
      "[embed:https://:::16/9]\n\n[embed:https://[invalid]:16/9]\n\nSee [embed:https://example.com/a:16/9] inline",
    );
    expect(html).not.toContain("<iframe");
  });
});
