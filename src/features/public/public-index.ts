import type { FillableRead } from "#db/fill-together.ts";
import { settingsRead } from "#db/settings/read.ts";
import { htmlResponse, notFoundResponse } from "#routes/response.ts";
import type { Review } from "#shared/reviews/types.ts";
import type { PublicNavProps } from "#templates/public/shared.tsx";
import type { NewsPostCard } from "#types";
import { publicNavProps } from "./site-nav.ts";
import { verifiedPageRead } from "./verified-page-read.ts";

/** An index has its own menu link only when it has cards to show. */
export const publicIndex = <Card extends NewsPostCard | Review>(
  section: "news" | "reviews",
  prepare: () => {
    reads: FillableRead[];
    rows: () => Card[] | Promise<Card[]>;
  },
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
  const readIndex = verifiedPageRead(1, async () => {
    const { reads, rows } = prepare();
    const nav = await publicNavProps(null, {
      content: intro(),
      pageReads: reads,
      section,
    });
    return { cards: await rows(), nav };
  });
  return async (): Promise<Response> => {
    const { cards, nav } = await readIndex(section);
    if (cards.length === 0) return notFoundResponse();
    return htmlResponse(render(cards, nav, settingsRead.websiteTitle, intro()));
  };
};
