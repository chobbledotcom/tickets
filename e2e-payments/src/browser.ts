/**
 * Playwright browser lifecycle + thin form/navigation helpers over a real Page.
 *
 * One browser process may hold any number of independent sessions (an owner
 * context, a cookie-free visitor context, a second signed-in owner window);
 * a single session is just the array-of-one case. The app is driven the way a
 * person drives it: fill fields by their accessible name, click buttons and
 * links by their visible text, and submit through the visible submit control —
 * never force, never `form.submit()`, so actionability, browser validation and
 * the app's own event handlers all run.
 */

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { lazyRef } from "#fp";
import { browserLaunchOptions } from "#scripts/browser-options.ts";
import {
  type Browser,
  chromium,
  type Locator,
  type Page,
} from "#scripts/playwright.ts";
import { armWitnessedAttempt, waitForInteractable } from "./click-witness.ts";
import { config } from "./config.ts";
import { log } from "./log.ts";
import { artifactsRoot } from "./server.ts";
import { stopScratchBrowser } from "./stop-browser.ts";
import { pollUntil } from "./util.ts";

export interface BrowserSession {
  /** Absolute base the page navigates against (tunnel or local). */
  baseUrl: string;
  bodyText: () => Promise<string>;
  browser: Browser;
  check: (name: string, value?: string) => Promise<void>;
  clickButton: (text: string) => Promise<void>;
  clickLink: (text: string) => Promise<void>;
  /** Save a screenshot AND the page HTML to the artifacts dir. */
  dumpPage: (label: string) => Promise<void>;
  fillField: (name: string, value: string) => Promise<void>;
  goto: (path: string) => Promise<void>;
  /** Open one more page in this session's context and leave it open: the
   * same person's second tab, kept across steps. The caller closes it; the
   * scenario's teardown closes the whole context for anything left open.
   * Act on its controls with clickControlOn, which carries the frame-idle
   * fallback the session's own clicks have. */
  openKeptPage: () => Promise<Page>;
  page: Page;
  screenshot: (label: string) => Promise<void>;
  select: (name: string, value: string) => Promise<void>;
  /** Click an arbitrary control and wait for the navigation it causes. */
  submitLocator: (locator: Locator) => Promise<void>;
  /** Type into a visible rich-text editing surface, such as a custom
   * question's markdown editor (whose backing textarea is hidden). */
  typeInto: (selector: string, text: string) => Promise<void>;
}

/** Fill a Playwright form input locator (not an array mutation). */
export const fillLocator = (
  locator: Locator,
  value: string,
  options?: Parameters<Locator["fill"]>[1],
): Promise<void> =>
  // single-assignment-ignore: Playwright locator fill is not array mutation
  locator.fill(value, options);

/**
 * Fill the named boxes, then press the named button. Nearly every form this
 * suite submits is that shape, so the caller names the boxes and the button
 * rather than writing the steps out.
 */
export const fillAndSubmit = async (
  session: BrowserSession,
  boxes: Record<string, string>,
  button: string,
): Promise<void> => {
  for (const [name, value] of Object.entries(boxes)) {
    await session.fillField(name, value);
  }
  await session.clickButton(button);
};

export interface AppBrowser {
  baseUrl: string;
  browser: Browser;
  /** A fresh independent session — its own cookies — against the app. */
  session: (artifactPrefix: string) => Promise<BrowserSession>;
  stop: () => Promise<void>;
}

/** Require the page body to carry this answer — one text, one pattern, or
 * any of several texts — saving the page before a concise failure. */
export const requirePageText = async (
  session: BrowserSession,
  expected: string | RegExp | readonly string[],
  artifact: string,
  message: string,
): Promise<void> => {
  const body = await session.bodyText();
  const carries =
    typeof expected === "string"
      ? body.includes(expected)
      : expected instanceof RegExp
        ? expected.test(body)
        : expected.some((answer) => body.includes(answer));
  if (carries) return;
  await session.dumpPage(artifact);
  throw new Error(`${message}\n${body.slice(0, 800)}`);
};

/** Read a link's href, failing loudly (with `whatFor`) when the link isn't
 *  there — so a missing nav target stops the run at the cause, not later. */
export const hrefOf = async (
  link: Locator,
  whatFor: string,
): Promise<string> => {
  const href = await link.getAttribute("href", {
    timeout: config.navTimeoutMs,
  });
  if (!href) throw new Error(whatFor);
  return href;
};

/** What acting through the page's own DOM APIs may be told. `onlyIfUnchecked`
 * leaves an already checked checkbox or radio alone, because a scripted click
 * would uncheck it where Locator.check leaves it checked. */
type DomActOptions = { onlyIfUnchecked?: boolean };

/** Act on a control through the page's own DOM APIs: `requestSubmit` for
 * a form's submit control (which runs browser validation and the app's
 * submit handlers), a scripted click for anything else. Typed without the
 * DOM library so both compile configs can check this module. */
const actThroughDom = async (
  locator: Locator,
  { onlyIfUnchecked = false }: DomActOptions = {},
): Promise<void> => {
  await locator.evaluate((element, onlyIfUnchecked) => {
    const control = element as {
      click: () => void;
      form?: { requestSubmit: (submitter?: unknown) => void } | null;
      type?: string;
      checked?: boolean;
    };
    if (
      onlyIfUnchecked &&
      (control.type === "checkbox" || control.type === "radio") &&
      control.checked
    ) {
      return;
    }
    if (control.type === "submit" && control.form) {
      control.form.requestSubmit(control);
      return;
    }
    control.click();
  }, onlyIfUnchecked);
};

/** Whether this page's renderer is currently producing animation frames.
 * Some headless Chromium builds stop scheduling compositor frames once a
 * form POST has happened; the page stays fully functional but Playwright's
 * pointer-action stability wait then hangs past its own timeout. Probing
 * once per navigation lets interaction skip the doomed ordinary attempt
 * instead of burning its whole timeout on every action. */
const frameProbes = new WeakMap<Page, () => Promise<boolean>>();

const frameProbeOf = (page: Page): (() => Promise<boolean>) => {
  const cached = frameProbes.get(page);
  if (cached) return cached;
  const [framesAreLive, setFramesLive] = lazyRef<Promise<boolean>>(() =>
    page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          const frames = globalThis as {
            requestAnimationFrame?: (callback: () => void) => number;
          };
          frames.requestAnimationFrame?.(() => resolve(true));
          setTimeout(() => resolve(false), 1_200);
        }),
    ),
  );
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) setFramesLive(null);
  });
  // single-assignment-ignore: caches frame probe per Playwright page instance
  frameProbes.set(page, framesAreLive);
  return framesAreLive;
};

/** Act through the page's own DOM APIs (see actThroughDom), waiting up to
 * the normal action timeout for a lazily mounted control to become visible
 * before checking that it is enabled. */
const throughDomIfInteractable = async (
  page: Page,
  control: Locator,
  options: DomActOptions = {},
): Promise<void> => {
  if (!(await waitForInteractable(control, config.actionTimeoutMs))) {
    throw new Error(`control is not visible or enabled at ${page.url()}`);
  }
  await actThroughDom(control, options);
};

/** Act on a control like a person when the renderer is healthy, and through
 * the page's own DOM APIs when it is frame-idle — or when the ordinary action
 * provably failed before its click dispatched (see armWitnessedAttempt).
 * `onlyIfUnchecked` reaches the DOM fallback, for check's idempotence. */
const actOnControl = async (
  page: Page,
  control: Locator,
  ordinary: () => Promise<void>,
  options: DomActOptions = {},
): Promise<void> => {
  const healthyRenderer = await frameProbeOf(page)();
  if (healthyRenderer) {
    const attempt = await armWitnessedAttempt(control);
    if (await attempt(ordinary)) return;
  }
  await throughDomIfInteractable(page, control, options);
};

/** Click a control on any page of a session's context — the session's own
 * page or a kept page from openKeptPage — with the same frame-idle fallback
 * as the session's own clicks (see actOnControl). */
export const clickControlOn = (page: Page, control: Locator): Promise<void> =>
  actOnControl(page, control, () =>
    control.click({ timeout: config.actionTimeoutMs }),
  );

/** Save non-empty HTTP child frames (e.g. hosted checkout iframes) alongside a
 * failure dump so cross-origin form state and validation alerts are captured. */
const dumpChildFrames = async (page: Page, prefix: string): Promise<void> => {
  for (const [index, frame] of page.frames().slice(1).entries()) {
    if (!frame.url().startsWith("http")) continue;
    try {
      const content = await frame.content();
      if (content.includes("<input") || content.includes('role="alert"')) {
        await writeFile(`${prefix}-frame-${index + 1}.html`, content);
      }
    } catch {
      // Evidence only: detached or unreachable frames must not stop teardown.
    }
  }
};

export const launchAppBrowser = async (
  baseUrl: string,
): Promise<AppBrowser> => {
  log(`Launching Chromium (headless=${config.headless})…`);
  const browser = await chromium.launch(
    browserLaunchOptions(config.headless, config.chromiumExecutable),
  );

  const session = async (artifactPrefix: string): Promise<BrowserSession> => {
    const context = await browser.newContext({
      baseURL: baseUrl,
      reducedMotion: "reduce",
    });
    context.setDefaultTimeout(config.navTimeoutMs);
    context.setDefaultNavigationTimeout(config.navTimeoutMs);
    const page = await context.newPage();
    page.on("console", (m) => {
      if (m.type() === "error") log(`  [browser console.error] ${m.text()}`);
    });

    const T = config.actionTimeoutMs;

    /** The first form field with this name on the page. */
    const thisField = (name: string): Locator =>
      page.locator(`[name="${cssEscape(name)}"]`).first();

    /** Log where we ended up after a navigation (breadcrumb for the CI logs). */
    const logWhere = async (prefix: string): Promise<void> => {
      try {
        const title = (await page.title()).trim();
        log(`    ${prefix} → ${page.url()}${title ? ` (${title})` : ""}`);
      } catch {
        // page is mid-navigation; ignore
      }
    };

    /** Save a screenshot AND the page HTML for debugging; the artifact prefix
     * (the case id) keeps scenarios from overwriting each other's evidence. */
    const dumpPage = async (label: string): Promise<void> => {
      const prefix = join(artifactsRoot, `${artifactPrefix}-${label}`);
      const png = `${prefix}.png`;
      const html = `${prefix}.html`;
      await page
        .screenshot({ fullPage: true, path: png, timeout: T })
        .catch(() => {
          // Evidence only: one failed artifact must not stop the other.
        });
      await page
        .content()
        .then((c) => writeFile(html, c))
        .catch(() => {
          // Evidence only: one failed artifact must not stop the other.
        });
      await dumpChildFrames(page, prefix);
      log(`  saved artifacts: ${png} (+ .html)`);
    };

    /** Click a control like a person (see actOnControl for the fallback). */
    const clickControl = (control: Locator): Promise<void> =>
      clickControlOn(page, control);

    /** Click and let the resulting navigation settle. A scripted submit's
     * navigation starts only after the click returns, so when the URL has not
     * moved yet, wait for the commit to land — a control that deliberately
     * stays put (an in-page toggle) simply keeps its old URL. */
    const clickAndSettle = async (locator: Locator): Promise<void> => {
      const before = page.url();
      await clickControl(locator);
      await page.waitForLoadState("domcontentloaded");
      if (page.url() === before) {
        await page
          .waitForURL((url) => url.toString() !== before, {
            timeout: T,
            waitUntil: "domcontentloaded",
          })
          .catch(() => {
            // A control that stays put keeps its old URL on purpose.
          });
      }
    };

    /** Click the first control with this role and visible name, then settle.
     * `namedClick` is the api-facing entry: announce `word`, then click. */
    const clickNamedControl = async (
      role: "button" | "link",
      text: string,
    ): Promise<void> => {
      await clickAndSettle(
        page.getByRole(role, { exact: false, name: text }).first(),
      );
      await logWhere(`${role} "${text}"`);
    };
    const namedClick =
      (role: "button" | "link", word: string) =>
      async (text: string): Promise<void> => {
        log(`  ${word} "${text}"`);
        await clickNamedControl(role, text);
      };

    return {
      baseUrl,
      bodyText: () => page.locator("body").innerText({ timeout: T }),
      browser,
      check: async (name, value) => {
        log(`  check ${name}${value ? `=${value}` : ""}`);
        const control =
          value === undefined
            ? thisField(name)
            : page
                .locator(
                  `[name="${cssEscape(name)}"][value="${cssEscape(value)}"]`,
                )
                .first();
        await actOnControl(page, control, () => control.check({ timeout: T }), {
          onlyIfUnchecked: true,
        });
      },
      clickButton: namedClick("button", "submit"),
      clickLink: namedClick("link", "link"),
      dumpPage,
      fillField: async (name, value) => {
        log(`  fill ${name}`);
        await fillLocator(thisField(name), value, { timeout: T });
      },
      goto: async (path) => {
        log(`  goto ${path}`);
        await page.goto(path, { waitUntil: "domcontentloaded" });
        await logWhere("goto");
      },
      openKeptPage: (): Promise<Page> => context.newPage(),
      page,
      screenshot: (label) => dumpPage(label),
      select: async (name, value) => {
        log(`  select ${name}=${value}`);
        await thisField(name).selectOption(value, { timeout: T });
      },
      submitLocator: async (locator) => {
        await clickAndSettle(locator);
        await logWhere("submit");
      },
      typeInto: async (selector, text) => {
        log(`  type into ${selector}`);
        const surface = page.locator(selector).first();
        await clickControl(surface);
        await surface.pressSequentially(text, { timeout: T });
      },
    };
  };

  return {
    baseUrl,
    browser,
    session,
    stop: () => stopScratchBrowser(browser),
  };
};

/**
 * Capture the exact app return URL the checkout produced (e.g.
 * `/payment/success?session_id=…`). Interception proved unreliable — a
 * Stripe cross-origin redirect can slip past both page- and context-level
 * Playwright routes — so this watches the visitor's URL bar instead: the
 * moment it lands on the app's return path, that URL (the checkout's own
 * return binding, not a reconstruction) is the answer. The booking race is
 * safe without holding: the app's processed-payment reservation makes the
 * later replay idempotent whichever of the webhook or the return books
 * first, and the scenario's roster step waits for exactly one booking
 * before the replay runs.
 */
export const holdFirstAppReturn = (
  session: BrowserSession,
): { capturedUrl: () => Promise<string> } => {
  const appOrigin = new URL(session.baseUrl).origin;
  return {
    capturedUrl: async (): Promise<string> => {
      const landed = await pollUntil(90_000, () => {
        try {
          const here = new URL(session.page.url());
          return Promise.resolve(
            here.origin === appOrigin && here.pathname === "/payment/success"
              ? session.page.url()
              : null,
          );
        } catch {
          return Promise.resolve(null);
        }
      });
      if (typeof landed !== "string") {
        throw new Error(
          `the visitor never reached the app return (at ${session.page.url()})`,
        );
      }
      return landed;
    },
  };
};

/** Minimal CSS attribute-value escape for form field names. */
const cssEscape = (v: string): string => v.replace(/"/g, '\\"');
