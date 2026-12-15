import { Buffer } from "node:buffer";
import { withCleanup } from "#scripts/cleanup.ts";
import { collectItemsAsync } from "#scripts/fp.ts";
import type { LoopbackServer } from "#scripts/loopback-server.ts";
import type { Browser, BrowserContext, Page } from "#scripts/playwright.ts";
import {
  SCREENSHOT_PROFILES,
  screenshotContextOptions,
} from "#scripts/screenshots/profile.ts";
import type { SpecCatalog } from "#scripts/specs/types.ts";
import { isAllowedEvidenceRequest } from "./browser.ts";
import type {
  CaptureScenario,
  EvidenceHookCase,
  EvidenceWorld,
} from "./hook.ts";
import { evidencePagePath } from "./pages.ts";
import { resolveEvidenceScenario } from "./resolve.ts";
import {
  type EvidenceCaptureDeclaration,
  parseEvidenceDeclarations,
} from "./schema.ts";
import { storeEvidenceCss } from "./style.ts";
import type { ReadEvidenceTheme } from "./themes.ts";

/** Per-page capture timeout. The After hook has EVIDENCE_HOOK_TIMEOUT_MS
 * (hook.ts) for all captures in one scenario; keep the declaration×profile
 * count small enough to fit within it as EVIDENCE_CAPTURES grows. */
const CAPTURE_TIMEOUT_MS = 60_000;

interface EvidenceCaptureDependencies {
  capturePage: (
    page: Page,
    elementSelector?: string,
  ) => Promise<{ png: Uint8Array }>;
  declarations: readonly EvidenceCaptureDeclaration[];
  getCookie: () => Promise<string>;
  launchBrowser: () => Promise<Browser>;
  readCatalog: () => Promise<SpecCatalog>;
  readTheme: ReadEvidenceTheme;
  startServer: () => LoopbackServer;
  waitForPage: (page: Page) => Promise<void>;
  writeCss: (css: string) => Promise<void>;
}

const browserCookie = async (
  baseUrl: string,
  cookie: string,
): Promise<{ name: string; url: string; value: string }> => {
  const [pair] = cookie.split(";", 1);
  if (!pair) throw new Error("Test owner cookie is malformed");
  const splitAt = pair.indexOf("=");
  if (splitAt < 1 || splitAt === pair.length - 1) {
    throw new Error("Test owner cookie is malformed");
  }
  return {
    name: pair.slice(0, splitAt),
    url: baseUrl,
    value: pair.slice(splitAt + 1),
  };
};

const blockOutboundRequests = async (
  context: BrowserContext,
  baseUrl: string,
  onBlocked: (url: string) => void,
): Promise<void> => {
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (isAllowedEvidenceRequest(baseUrl, url.href)) {
      await route.continue();
      return;
    }
    onBlocked(url.href);
    await route.abort("blockedbyclient");
  });
};

const assertNoBlockedRequests = (blocked: ReadonlySet<string>): void => {
  if (blocked.size === 0) return;
  throw new Error(
    `Evidence page requested blocked URLs: ${[...blocked].toSorted().join(", ")}`,
  );
};

const captureProfile = async (
  browser: Browser,
  baseUrl: string,
  world: EvidenceWorld,
  declaration: EvidenceCaptureDeclaration,
  profileName: keyof typeof SCREENSHOT_PROFILES,
  dependencies: EvidenceCaptureDependencies,
): Promise<void> => {
  const profile = SCREENSHOT_PROFILES[profileName];
  const theme = await dependencies.readTheme(declaration.id);
  await storeEvidenceCss(declaration, theme, dependencies.writeCss);
  const context = await browser.newContext({
    baseURL: baseUrl,
    ...screenshotContextOptions(profile),
  });
  await withCleanup(async () => {
    const { items: blocked, result: png } = await collectItemsAsync(
      async (recordBlocked: (url: string) => void) => {
        await blockOutboundRequests(context, baseUrl, recordBlocked);
        await context.addCookies([
          await browserCookie(
            baseUrl,
            world.evidenceCookies.get(declaration.id) ??
              (await dependencies.getCookie()),
          ),
        ]);
        const page = await context.newPage();
        page.setDefaultTimeout(CAPTURE_TIMEOUT_MS);
        const path = evidencePagePath(declaration, world.evidencePages);
        await page.goto(path, {
          waitUntil: "domcontentloaded",
        });
        // Download previews are self-contained documents, so they cannot read the
        // custom CSS stored for application pages.
        if (path.startsWith("data:text/html,") && theme !== "") {
          await page.addStyleTag({ content: theme });
        }
        await dependencies.waitForPage(page);
        const { png } = await dependencies.capturePage(
          page,
          declaration.element,
        );
        return png;
      },
    );
    assertNoBlockedRequests(new Set(blocked));
    await world.attach(Buffer.from(png), {
      fileName: `${declaration.id}--${profile.name}.png`,
      mediaType: "image/png",
    });
  }, [() => context.close()]);
};

export const defineEvidenceCapture =
  (dependencies: EvidenceCaptureDependencies): CaptureScenario =>
  async (world: EvidenceWorld, hook: EvidenceHookCase) => {
    const catalog = await dependencies.readCatalog();
    const declarations = parseEvidenceDeclarations(
      dependencies.declarations,
      catalog,
    );
    const scenario = resolveEvidenceScenario(
      catalog,
      hook.gherkinDocument,
      hook.pickle,
    );
    const selected = declarations.filter(
      ({ caseId }) => caseId === scenario.case.id,
    );
    if (selected.length === 0) {
      throw new Error(
        `No evidence capture declared for @case:${scenario.case.id}`,
      );
    }
    const server = dependencies.startServer();
    await withCleanup(async () => {
      const browser = await dependencies.launchBrowser();
      await withCleanup(async () => {
        for (const declaration of selected) {
          for (const profile of declaration.profiles) {
            await captureProfile(
              browser,
              server.baseUrl,
              world,
              declaration,
              profile,
              dependencies,
            );
          }
        }
      }, [() => browser.close()]);
    }, [() => server.close()]);
  };
