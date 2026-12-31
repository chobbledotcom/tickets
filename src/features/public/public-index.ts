import { type PagePart, readPage } from "#db/fill-together.ts";
import { settingsRead } from "#db/settings/read.ts";
import { htmlResponse, notFoundResponse } from "#features/http/response.ts";
import type { Review } from "#features/reviews/types.ts";
import type { PublicNavProps } from "#templates/public/shared.tsx";
import type { NewsPostCard } from "#types";
import { pageLayout } from "./page-media.ts";
import { publicMenu } from "./site-nav.ts";
import { definePageRead } from "./verified-page-read.ts";

/** An index has its own menu link only when it has cards to show. */
export const publicIndex = <Card extends NewsPostCard | Review>(
  section: "news" | "reviews",
  prepare: () => PagePart<Card[]>,
  render: (
    cards: Card[],
    nav: PublicNavProps,
    title: string,
    intro: string,
  ) => string,
) => {
  const intro = () =>
    section === "news"
      ? settingsRead.newsIntroText
      : settingsRead.reviewsIntroText;
  const readIndex = definePageRead({
    cache: "fixed",
    read: () =>
      readPage({
        cards: prepare(),
        ...pageLayout(intro(), publicMenu(null, { section })),
      }),
  });
  return async (): Promise<Response> => {
    const { cards, nav } = await readIndex();
    if (cards.length === 0) return notFoundResponse();
    return htmlResponse(render(cards, nav, settingsRead.websiteTitle, intro()));
  };
};
