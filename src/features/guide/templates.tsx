/**
 * Admin guide page — FAQ-style help for administrators, assembled from one
 * ordered list of {@link GuideSection}s. The schema, and the reason the guide
 * is data, are in ./guide/components.tsx.
 */

import { t } from "#i18n";
import type { Child } from "#jsx/jsx-runtime.ts";
import type { AdminSurfaceContext } from "#shared/admin-surface/definitions.ts";
import type { AdminDestinationId } from "#shared/admin-surface/ids.ts";
import {
  renderAdminPageSpec,
  resolveSurfaceBody,
  type SurfaceBody,
} from "#templates/admin/admin-page-spec.tsx";
import type { AdminSession } from "#types";
import { accountsSections } from "./accounts.tsx";
import {
  type GuideHostConfig,
  type GuideSection,
  renderGuideSections,
} from "./components.tsx";
import { domainsSections } from "./domains.tsx";
import { emailSections } from "./email.tsx";
import { externalSourcesSection } from "./external-sources.tsx";
import { gettingStartedSections } from "./getting-started.tsx";
import { importExportSections } from "./import-export.tsx";
import { integrationsSections } from "./integrations.tsx";
import { listingsSections, textFormattingSection } from "./listings.tsx";
import { operationsSections } from "./operations.tsx";
import { paymentsSections } from "./payments.tsx";
import { taxSection } from "./tax.tsx";
import { ticketsSections } from "./tickets.tsx";

/** The whole guide as one ordered list of sections. */
export const guideSections = (
  hostConfig?: GuideHostConfig,
  surface?: AdminSurfaceContext,
): GuideSection[] => [
  ...gettingStartedSections(),
  ...listingsSections(),
  ...importExportSections(),
  ...paymentsSections(),
  taxSection,
  ...ticketsSections(hostConfig),
  ...accountsSections(),
  ...emailSections(hostConfig),
  ...domainsSections(surface),
  ...integrationsSections(),
  externalSourcesSection,
  ...operationsSections(),
];

/**
 * Shared shell for the guide pages: the admin shell plus the prose heading that
 * both `adminGuidePage` and `adminFormattingHelpPage` wrap their sections in.
 */
type GuideShellProps = {
  route: AdminDestinationId;
  heading: string;
  proseExtra?: Child;
  sections: SurfaceBody;
  session: AdminSession;
  title: string;
};

const guideShell = ({
  route,
  heading,
  proseExtra,
  sections,
  session,
  title,
}: GuideShellProps): string =>
  renderAdminPageSpec({
    body: (surface) => (
      <>
        <div class="prose">
          <h2>{heading}</h2>
          {proseExtra}
        </div>
        {resolveSurfaceBody(sections, surface)}
      </>
    ),
    bodyClass: "guide",
    contentClassName: "guide-page",
    route,
    session,
    title,
  });

export const adminGuidePage = (
  adminSession: AdminSession,
  hostConfig?: GuideHostConfig,
): string =>
  guideShell({
    heading: t("guide.title"),
    proseExtra: <p class="search-hint">{t("guide.search_hint")}</p>,
    route: "guide",
    sections: (surface) =>
      renderGuideSections(guideSections(hostConfig, surface)),
    session: adminSession,
    title: t("guide.title"),
  });

/**
 * Standalone markdown formatting-help page. The full guide is staff-only (its
 * body links to many owner/staff pages), but markdown formatting help is
 * needed by every content role, including editors. Wherever a markdown field
 * shows the "Formatting help" hint, this renders just the editor-safe Text
 * Formatting section so that link never dead-ends.
 */
export const adminFormattingHelpPage = (adminSession: AdminSession): string =>
  guideShell({
    heading: t("guide.sections.text_formatting"),
    route: "formatting",
    sections: renderGuideSections([textFormattingSection]),
    session: adminSession,
    title: t("guide.sections.text_formatting"),
  });
