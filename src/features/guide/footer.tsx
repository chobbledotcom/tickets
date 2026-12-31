// effects: pure
/**
 * The links from admin pages into the guide. A link names its section by a
 * checked anchor, and its label is the heading of that section.
 */

import { t } from "#i18n";
import {
  adminDestinationAllowed,
  adminPattern,
} from "#shared/admin-surface/index.ts";
import { GuideLink } from "#templates/components/actions.tsx";
import type { SurfaceViewer } from "#templates/components/surface-link.tsx";
import { type GuideSectionId, sectionHeading } from "./anchors.ts";

/** The address of one guide section. */
export const guideHref = (id: GuideSectionId): string =>
  `${adminPattern("guide")}#${id}`;

/** The guide link at the very bottom of a page body. The guide route decides
 *  who can open it, so a viewer that the route refuses gets no link. */
export const guideFooter = (
  id: GuideSectionId,
  surface: SurfaceViewer,
): JSX.Element | null => {
  if (!adminDestinationAllowed("guide", surface.adminLevel, surface.mode)) {
    return null;
  }
  const section = t(`guide.sections.${sectionHeading(id).titleKey}`);
  return (
    <p class="guide-footer">
      <GuideLink href={guideHref(id)}>
        {t("guide.footer_link", { section })}
      </GuideLink>
    </p>
  );
};
