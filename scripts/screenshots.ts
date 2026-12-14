import { dirname, fromFileUrl, join, resolve } from "@std/path";
import * as v from "valibot";
import { reduce } from "#fp";
import { chromium, type Page } from "#scripts/playwright.ts";
import {
  PREVIEW_ATTENDEES,
  PREVIEW_LISTING,
} from "#scripts/preview/fixtures.ts";
import { defineScreenshotBrowserLauncher } from "./browser-options.ts";
import {
  type ScreenshotAppServer,
  startScreenshotAppServer,
} from "./screenshots/app-server.ts";
import { chromiumExecutable } from "./screenshots/browser.ts";
import {
  capturePreparedLayers,
  capturePreparedPage,
  installLayerCaptureClock,
} from "./screenshots/capture.ts";
import { isolateElementCss } from "./screenshots/checks.ts";
import type { Rgb } from "./screenshots/color.ts";
import { SCREENSHOT_LAYER_NAMES } from "./screenshots/layers.ts";
import {
  parseScreenshotOptions,
  type ScreenshotName,
  type ThemeName,
} from "./screenshots/options.ts";
import {
  MOBILE_SCREENSHOT_PROFILE,
  screenshotContextOptions,
} from "./screenshots/profile.ts";
import { waitForScreenshotPage } from "./screenshots/readiness.ts";
import {
  loadScreenshotScenario,
  type ScreenshotScenario,
} from "./screenshots/scenario.ts";
import { setUpScreenshotAdmin, submitServedForm } from "./screenshots/setup.ts";
import {
  applySocialTarget,
  type SocialTargetName,
} from "./screenshots/social.ts";
import { addScreenshotStyle } from "./screenshots/style.ts";

const ROOT = dirname(dirname(fromFileUrl(import.meta.url)));
const TIMEOUT_MS = 60_000;
const launchScreenshotBrowser = defineScreenshotBrowserLauncher(
  chromium,
  chromiumExecutable,
);

interface SceneContext {
  listingId: string;
  publicPath: string;
}

interface Scene {
  element?: (context: SceneContext) => string;
  path: (context: SceneContext) => string;
  prepare?: (page: Page) => Promise<void>;
}

const at =
  (path: string): Scene["path"] =>
  () =>
    path;

const SCREENSHOT_LISTING_PATH = "/admin/listing/new?template=custom";

const SCREENSHOT_LISTING = {
  date: "2030-06-14",
  description:
    "A full evening of live music, local food and independent artists.",
  location: PREVIEW_LISTING.location,
  maxAttendees: 240,
  maxQuantity: 8,
  name: "Summer Sessions 2026",
  time: "18:30",
  unitPriceMinor: 1850,
} as const;

/** Fill one named field. The force skips the page's overlay checks. */
const fillField = async (
  page: Page,
  name: string,
  value: string,
): Promise<void> => {
  await page.locator(`[name="${name}"]`).fill(value, { force: true });
};

const SCREENSHOT_LISTING_FIELDS = {
  dateDate: SCREENSHOT_LISTING.date,
  dateTime: SCREENSHOT_LISTING.time,
  location: SCREENSHOT_LISTING.location,
  maxAttendees: String(SCREENSHOT_LISTING.maxAttendees),
  maxQuantity: String(SCREENSHOT_LISTING.maxQuantity),
  name: SCREENSHOT_LISTING.name,
  unitPrice: (SCREENSHOT_LISTING.unitPriceMinor / 100).toFixed(2),
} as const;

/** Fill the example listing form. The guide and the screenshot setup use the
 * same values, so a recorded guide and its stills show one listing. */
const fillListingForm = async (page: Page): Promise<void> => {
  await reduce(
    async (previous: Promise<void>, [name, value]: [string, string]) => {
      await previous;
      await fillField(page, name, value);
    },
    Promise.resolve(),
  )(Object.entries(SCREENSHOT_LISTING_FIELDS));
  await page
    .locator(".md-editor .ProseMirror")
    .fill(SCREENSHOT_LISTING.description);
};

const SCENES: Record<ScreenshotName, Scene> = {
  "activity-log": { path: at("/admin/log") },
  "add-attendee-form": {
    element: ({ listingId }) =>
      `form[action="/admin/listing/${listingId}/attendee"]`,
    path: ({ listingId }) => `/admin/listing/${listingId}/attendees`,
  },
  /* jscpd:ignore-start -- static screenshot page route entries, not code */
  "attendees-list": { path: at("/admin/attendees") },
  calendar: { path: at("/admin/calendar") },
  dashboard: { path: at("/admin/") },
  groups: { path: at("/admin/groups") },
  guide: { path: at("/admin/guide") },
  /* jscpd:ignore-end */
  listing: {
    path: ({ listingId }) => `/admin/listing/${listingId}`,
  },
  "listing-attendees": {
    path: ({ listingId }) => `/admin/listing/${listingId}/attendees`,
  },
  "listing-form": {
    element: at('form[action="/admin/listing"]'),
    path: at(SCREENSHOT_LISTING_PATH),
    prepare: fillListingForm,
  },
  "public-listing": { path: ({ publicPath }) => publicPath },
  sessions: { path: at("/admin/sessions") },
  settings: { path: at("/admin/settings") },
  users: { path: at("/admin/users") },
};

/** Send one admin API write from the signed-in page. */
const apiWrite = async (
  page: Page,
  path: string,
  body: unknown,
): Promise<unknown> => {
  const csrfToken = await page
    .locator('input[name="csrfToken"]')
    .first()
    .inputValue();
  const response = await page.request.post(path, {
    data: body,
    headers: { "x-csrf-token": csrfToken },
  });
  const answer: unknown = await response.json();
  if (!response.ok()) {
    throw new Error(
      `${path} answered ${response.status()}: ${JSON.stringify(answer)}`,
    );
  }
  return answer;
};

/** Create the example listing and its attendee through the admin API. */
const createScreenshotRecords = async (page: Page): Promise<string> => {
  const answer = await apiWrite(page, "/api/admin/listings", {
    date: `${SCREENSHOT_LISTING.date}T${SCREENSHOT_LISTING.time}:00.000Z`,
    listing_type: "standard",
    max_attendees: SCREENSHOT_LISTING.maxAttendees,
    max_quantity: SCREENSHOT_LISTING.maxQuantity,
    name: SCREENSHOT_LISTING.name,
    unit_price: SCREENSHOT_LISTING.unitPriceMinor,
  });
  const listingId = v.parse(
    v.object({ listing: v.object({ id: v.number() }) }),
    answer,
  ).listing.id;
  await apiWrite(page, "/api/admin/attendees", {
    email: "ann@example.com",
    lines: [{ listingId, quantity: 1 }],
    name: PREVIEW_ATTENDEES[0].name,
  });
  return String(listingId);
};

const setupApp = async (
  page: Page,
  server: ScreenshotAppServer,
): Promise<SceneContext> => {
  const { baseUrl } = server;
  await setUpScreenshotAdmin(page, baseUrl);
  await server.enableStripe();
  const listingId = await createScreenshotRecords(page);

  await page.goto(`${baseUrl}/admin/listing/${listingId}`);
  const publicHref = await page
    .locator('a[href*="/ticket/"]:not([href$="/qr"])')
    .first()
    .getAttribute("href");
  if (!publicHref) throw new Error("Could not find the listing's public link.");
  const publicPath = new URL(publicHref, baseUrl).pathname;
  return { listingId, publicPath };
};

const cssFor = async (theme: ThemeName): Promise<string> =>
  theme === "default"
    ? ""
    : await Deno.readTextFile(
        join(ROOT, "scripts", "screenshots", "themes", `${theme}.css`),
      );

const applyTheme = async (
  page: Page,
  baseUrl: string,
  theme: ThemeName,
  extraCss = "",
): Promise<void> => {
  await page.goto(`${baseUrl}/admin/settings/appearance`);
  const form = page.locator('form[action="/admin/settings/custom-css"]');
  await form
    .locator('[name="customCss"]')
    .fill(`${await cssFor(theme)}\n${extraCss}`, { force: true });
  await submitServedForm(page, 'form[action="/admin/settings/custom-css"]');
};

const captureAndWrite = async (
  page: Page,
  outputPath: string,
  elementSelector?: string,
  fullPage = false,
): Promise<Rgb> => {
  const screenshot = await capturePreparedPage(page, elementSelector, fullPage);
  await Deno.writeFile(outputPath, screenshot.png);
  return screenshot.background;
};

const capture = async (
  page: Page,
  baseUrl: string,
  context: SceneContext,
  name: ScreenshotName,
  outputPath: string,
  elementSelector?: string,
): Promise<Rgb> => {
  const scene = SCENES[name];
  await page.goto(`${baseUrl}${scene.path(context)}`, {
    waitUntil: "networkidle",
  });
  await scene.prepare?.(page);
  await waitForScreenshotPage(page);
  return captureAndWrite(page, outputPath, elementSelector);
};

const writeSocialVariants = async (
  sourcePath: string,
  outputDir: string,
  baseName: string,
  logPrefix: string,
  background: Rgb,
  targets: readonly SocialTargetName[],
): Promise<void> => {
  for (const target of targets) {
    const variantName = `${baseName}__${target}`;
    await applySocialTarget(
      sourcePath,
      join(outputDir, `${variantName}.png`),
      target,
      background,
    );
    console.log(`${logPrefix}${variantName}.png`);
  }
};

const captureScenario = async (
  scenario: ScreenshotScenario,
  page: Page,
  server: ScreenshotAppServer,
  outputDir: string,
  social: readonly SocialTargetName[] = [],
  layers = false,
): Promise<void> => {
  const { baseUrl } = server;
  const captureCss = `${scenario.css}\n${
    scenario.elementSelector ? isolateElementCss(scenario.elementSelector) : ""
  }`;
  if (scenario.adminSetup !== false) {
    await setUpScreenshotAdmin(page, baseUrl, scenario.setupUsername);
    await server.enableStripe();
    await applyTheme(page, baseUrl, "default", captureCss);
  }
  await scenario.run({
    balancePathFor: async (attendeeId) => {
      const { signBalanceToken } = await import("#shared/balance-link.ts");
      return `/pay/${await signBalanceToken(attendeeId)}`;
    },
    baseUrl,
    page,
    submit: (formSelector) => submitServedForm(page, formSelector),
  });
  if (scenario.adminSetup === false) {
    await addScreenshotStyle(page, captureCss);
  }
  await waitForScreenshotPage(page);
  const outputPath = join(outputDir, `${scenario.name}.png`);
  const layered = layers
    ? await capturePreparedLayers(
        page,
        scenario.elementSelector,
        scenario.fullPage,
      )
    : undefined;
  const background = layered
    ? layered.background
    : await captureAndWrite(
        page,
        outputPath,
        scenario.elementSelector,
        scenario.fullPage,
      );
  if (layered) await Deno.writeFile(outputPath, layered.png);
  console.log(`${scenario.name}.png`);
  if (layered) {
    for (const layer of SCREENSHOT_LAYER_NAMES) {
      const name = `${scenario.name}__layer-${layer}.png`;
      await Deno.writeFile(join(outputDir, name), layered.layers[layer]);
      console.log(name);
    }
  }
  await writeSocialVariants(
    outputPath,
    outputDir,
    scenario.name,
    "",
    background,
    social,
  );
};

const installLayerClock = (page: Page, layers: boolean): Promise<void> =>
  layers ? installLayerCaptureClock(page) : Promise.resolve();

const elementCaptureCss = (selector: string | undefined): string =>
  selector ? isolateElementCss(selector) : "";

const main = async (): Promise<void> => {
  Deno.env.set("PW_TEST_SCREENSHOT_NO_FONTS_READY", "1");
  const options = parseScreenshotOptions(Deno.args);
  const outputDir = resolve(ROOT, options.outputDir);
  await Deno.mkdir(outputDir, { recursive: true });
  const scenario = options.scenarioPath
    ? await loadScreenshotScenario(resolve(ROOT, options.scenarioPath))
    : undefined;
  const server = await startScreenshotAppServer();
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    browser = await launchScreenshotBrowser();
    const context = await browser.newContext({
      baseURL: server.baseUrl,
      ...screenshotContextOptions(MOBILE_SCREENSHOT_PROFILE),
    });
    const page = await context.newPage();
    await installLayerClock(page, options.layers ?? false);
    page.setDefaultTimeout(TIMEOUT_MS);
    if (scenario) {
      await captureScenario(
        scenario,
        page,
        server,
        outputDir,
        options.social ?? [],
        options.layers ?? false,
      );
      return;
    }
    const sceneContext = await setupApp(page, server);
    for (const theme of options.themes) {
      const themeDir = join(outputDir, theme);
      await Deno.mkdir(themeDir, { recursive: true });
      for (const name of options.names) {
        const elementSelector =
          options.elementSelector ?? SCENES[name].element?.(sceneContext);
        await applyTheme(
          page,
          server.baseUrl,
          theme,
          elementCaptureCss(elementSelector),
        );
        const outputPath = join(themeDir, `${name}.png`);
        const background = await capture(
          page,
          server.baseUrl,
          sceneContext,
          name,
          outputPath,
          elementSelector,
        );
        console.log(`${theme}/${name}.png`);
        await writeSocialVariants(
          outputPath,
          themeDir,
          name,
          `${theme}/`,
          background,
          options.social ?? [],
        );
      }
    }
  } finally {
    await browser?.close();
    await server.stop();
  }
};

if (import.meta.main) await main();
