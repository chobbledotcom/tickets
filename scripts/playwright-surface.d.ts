/// <reference lib="dom" />

/** Narrow Playwright surface used by scripts and browser contract tests. */

import type { Buffer } from "node:buffer";
import type { ClosableBrowser } from "#e2e/stop-browser.ts";
import type { BrowserTimeoutTarget } from "#scripts/browser-options.ts";

export type DomNode = HTMLElement | SVGElement;
export type MouseButton = "left" | "middle" | "right";
export type ClockTime = number | string | Date;
export type SelectOptionValue =
  | string
  | string[]
  | { label?: string; value?: string };

export interface TimeoutOptions {
  timeout?: number;
}

export interface ForceOptions extends TimeoutOptions {
  force?: boolean;
}

export interface DelayOptions extends TimeoutOptions {
  delay?: number;
}

export interface LaunchOptions {
  args?: string[];
  env?: Record<string, string | undefined>;
  executablePath?: string;
  headless?: boolean;
  ignoreDefaultArgs?: boolean | string[];
}

export interface BrowserContextOptions {
  baseURL?: string;
  colorScheme?: "dark" | "light" | "no-preference" | null;
  deviceScaleFactor?: number;
  ignoreHTTPSErrors?: boolean;
  locale?: string;
  reducedMotion?: "no-preference" | "reduce" | null;
  serviceWorkers?: "allow" | "block";
  timezoneId?: string;
  viewport?: { height: number; width: number } | null;
}

export interface CDPSession {
  detach(): Promise<void>;
  on(
    event: "Page.screencastFrame",
    listener: (payload: {
      data: string;
      metadata: { timestamp?: number };
      sessionId: number;
    }) => void,
  ): this;
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

export interface BoundingBox {
  height: number;
  width: number;
  x: number;
  y: number;
}

export interface LocatorFilterOptions {
  has?: Locator;
  hasNot?: Locator;
  hasNotText?: string | RegExp;
  hasText?: string | RegExp;
}

export interface ExactTextOptions {
  exact?: boolean;
}

export interface ScreenshotOptions extends TimeoutOptions {
  animations?: "allow" | "disabled";
  caret?: "hide" | "initial";
  clip?: BoundingBox;
  fullPage?: boolean;
  omitBackground?: boolean;
  path?: string;
  type?: "jpeg" | "png";
}

export interface NavigationOptions extends TimeoutOptions {
  waitUntil?: "commit" | "domcontentloaded" | "load" | "networkidle";
}

export interface ScreenshotTarget {
  screenshot(options?: ScreenshotOptions): Promise<Buffer>;
}

export interface EvaluateMethod<Node> {
  <R>(pageFunction: (node: Node) => R | Promise<R>): Promise<R>;
  <R, Arg>(
    pageFunction: (node: Node, arg: Arg) => R | Promise<R>,
    arg: Arg,
  ): Promise<R>;
}

export interface LocatorRoot {
  getByLabel(text: string | RegExp, options?: ExactTextOptions): Locator;
  getByRole(
    role: string,
    options?: { exact?: boolean; name?: string | RegExp },
  ): Locator;
  getByText(text: string | RegExp, options?: ExactTextOptions): Locator;
  getByTitle(text: string | RegExp, options?: ExactTextOptions): Locator;
  locator(selector: string, options?: LocatorFilterOptions): Locator;
}

export interface FrameLocator extends LocatorRoot {
  frameLocator(selector: string): FrameLocator;
}

export interface Frame extends LocatorRoot {
  content(): Promise<string>;
  url(): string;
}

export interface ElementHandle {
  evaluate: EvaluateMethod<DomNode>;
}

export type LocatorStateChecks = Record<
  | "isChecked"
  | "isDisabled"
  | "isEditable"
  | "isEnabled"
  | "isHidden"
  | "isVisible",
  (options?: TimeoutOptions) => Promise<boolean>
>;

export interface InputFilePayload {
  buffer: Uint8Array;
  mimeType: string;
  name: string;
}

export interface Locator
  extends LocatorRoot,
    LocatorStateChecks,
    ScreenshotTarget {
  allTextContents(): Promise<string[]>;
  boundingBox(options?: TimeoutOptions): Promise<BoundingBox | null>;
  check(options?: ForceOptions): Promise<void>;
  click(
    options?: ForceOptions & {
      button?: MouseButton;
      modifiers?: string[];
      noWaitAfter?: boolean;
      position?: { x: number; y: number };
    },
  ): Promise<void>;
  count(): Promise<number>;
  dispatchEvent(type: string, eventInit?: unknown): Promise<void>;
  elementHandle(options?: TimeoutOptions): Promise<ElementHandle | null>;
  evaluate: EvaluateMethod<DomNode>;
  evaluateAll: EvaluateMethod<DomNode[]>;
  fill(value: string, options?: ForceOptions): Promise<void>;
  filter(options?: LocatorFilterOptions): Locator;
  first(): Locator;
  focus(options?: TimeoutOptions): Promise<void>;
  getAttribute(name: string, options?: TimeoutOptions): Promise<string | null>;
  hover(
    options?: ForceOptions & { position?: { x: number; y: number } },
  ): Promise<void>;
  innerText(options?: TimeoutOptions): Promise<string>;
  inputValue(options?: TimeoutOptions): Promise<string>;
  last(): Locator;
  nth(index: number): Locator;
  or(locator: Locator): Locator;
  page(): Page;
  press(key: string, options?: DelayOptions): Promise<void>;
  pressSequentially(text: string, options?: DelayOptions): Promise<void>;
  scrollIntoViewIfNeeded(options?: TimeoutOptions): Promise<void>;
  selectOption(
    values: SelectOptionValue,
    options?: TimeoutOptions,
  ): Promise<string[]>;
  setInputFiles(
    files: string | string[] | InputFilePayload | InputFilePayload[],
    options?: TimeoutOptions,
  ): Promise<void>;
  textContent(options?: TimeoutOptions): Promise<string | null>;
  uncheck(options?: ForceOptions): Promise<void>;
  waitFor(
    options?: TimeoutOptions & {
      state?: "attached" | "detached" | "hidden" | "visible";
    },
  ): Promise<void>;
}

export interface PlaywrightRequest {
  headers(): Record<string, string>;
  method(): string;
  postData(): string | null;
  postDataJSON(): unknown;
  url(): string;
}

export interface HttpRequestOptions {
  headers?: Record<string, string>;
  maxRedirects?: number;
  method?: string;
}

export interface RouteRequestOptions extends HttpRequestOptions {
  postData?: string | Uint8Array;
  url?: string;
}

export type RouteUrlMatcher = string | RegExp | ((url: URL) => boolean);
export type RouteHandler = (
  route: Route,
  request: PlaywrightRequest,
) => Promise<void> | void;

export interface Route {
  abort(errorCode?: string): Promise<void>;
  continue(options?: RouteRequestOptions): Promise<void>;
  fetch(options?: RouteRequestOptions): Promise<APIResponse>;
  fulfill(options?: {
    body?: string | Uint8Array;
    contentType?: string;
    headers?: Record<string, string>;
    json?: unknown;
    response?: APIResponse;
    status?: number;
  }): Promise<void>;
  request(): PlaywrightRequest;
}

export interface APIResponse {
  body(): Promise<Uint8Array>;
  headers(): Record<string, string>;
  json(): Promise<unknown>;
  ok(): boolean;
  status(): number;
  text(): Promise<string>;
}

export interface APIRequestOptions extends HttpRequestOptions {
  data?: unknown;
  form?: Record<string, string | number | boolean>;
}

export type APIRequestContext = Record<
  "fetch" | "get" | "post",
  (url: string, options?: APIRequestOptions) => Promise<APIResponse>
>;

export interface Keyboard {
  down(key: string): Promise<void>;
  press(key: string, options?: { delay?: number }): Promise<void>;
  type(text: string, options?: { delay?: number }): Promise<void>;
  up(key: string): Promise<void>;
}

export interface Mouse {
  click(
    x: number,
    y: number,
    options?: { button?: MouseButton; delay?: number },
  ): Promise<void>;
  down(options?: { button?: MouseButton }): Promise<void>;
  move(x: number, y: number, options?: { steps?: number }): Promise<void>;
  up(options?: { button?: MouseButton }): Promise<void>;
  wheel(deltaX: number, deltaY: number): Promise<void>;
}

export interface Clock {
  fastForward(ticks: number | string): Promise<void>;
  install(options?: { time?: ClockTime }): Promise<void>;
  pauseAt(time: ClockTime): Promise<void>;
  resume(): Promise<void>;
  runFor(ticks: number | string): Promise<void>;
  setFixedTime(time: ClockTime): Promise<void>;
}

export interface ConsoleMessage {
  text(): string;
  type(): string;
}

export interface Dialog {
  accept(promptText?: string): Promise<void>;
  dismiss(): Promise<void>;
  message(): string;
  type(): string;
}

export interface PageEventMap {
  console: ConsoleMessage;
  dialog: Dialog;
  framenavigated: Frame;
  pageerror: Error;
  request: PlaywrightRequest;
  response: APIResponse;
}

export interface Page
  extends LocatorRoot,
    ScreenshotTarget,
    BrowserTimeoutTarget {
  addInitScript(
    script: string | { content?: string; path?: string } | (() => void),
  ): Promise<void>;
  addInitScript<Arg>(script: (arg: Arg) => void, arg: Arg): Promise<void>;
  addStyleTag(options: {
    content?: string;
    path?: string;
    url?: string;
  }): Promise<ElementHandle>;
  click(selector: string, options?: ForceOptions): Promise<void>;
  readonly clock: Clock;
  close(): Promise<void>;
  content(): Promise<string>;
  context(): BrowserContext;
  emulateMedia(options?: {
    colorScheme?: "dark" | "light" | "no-preference" | null;
    media?: "print" | "screen" | null;
    reducedMotion?: "no-preference" | "reduce" | null;
  }): Promise<void>;
  evaluate<R, Arg = undefined>(
    pageFunction: string | ((arg: Arg) => R | Promise<R>),
    arg?: Arg,
  ): Promise<R>;
  frameLocator(selector: string): FrameLocator;
  frames(): Frame[];
  goto(url: string, options?: NavigationOptions): Promise<APIResponse | null>;
  isClosed(): boolean;
  readonly keyboard: Keyboard;
  mainFrame(): Frame;
  readonly mouse: Mouse;
  on<EventName extends keyof PageEventMap>(
    event: EventName,
    listener: (payload: PageEventMap[EventName]) => void,
  ): this;
  reload(options?: NavigationOptions): Promise<APIResponse | null>;
  readonly request: APIRequestContext;
  route(url: RouteUrlMatcher, handler: RouteHandler): Promise<void>;
  selectOption(selector: string, values: SelectOptionValue): Promise<string[]>;
  setContent(html: string, options?: NavigationOptions): Promise<void>;
  setViewportSize(viewportSize: {
    height: number;
    width: number;
  }): Promise<void>;
  title(): Promise<string>;
  unroute(url: RouteUrlMatcher, handler?: RouteHandler): Promise<void>;
  url(): string;
  viewportSize(): { height: number; width: number } | null;
  waitForFunction<R, Arg = undefined>(
    pageFunction:
      | string
      | ((arg: Arg extends ElementHandle ? DomNode : Arg) => R),
    arg?: Arg,
    options?: TimeoutOptions & { polling?: number | "raf" },
  ): Promise<unknown>;
  waitForLoadState(
    state?: "domcontentloaded" | "load" | "networkidle",
    options?: TimeoutOptions,
  ): Promise<void>;
  waitForNavigation(
    options?: NavigationOptions & { url?: RouteUrlMatcher },
  ): Promise<APIResponse | null>;
  waitForTimeout(timeout: number): Promise<void>;
  waitForURL(url: RouteUrlMatcher, options?: NavigationOptions): Promise<void>;
}

export interface BrowserContext extends BrowserTimeoutTarget {
  addCookies(
    cookies: {
      domain?: string;
      expires?: number;
      httpOnly?: boolean;
      name: string;
      path?: string;
      sameSite?: "Lax" | "None" | "Strict";
      secure?: boolean;
      url?: string;
      value: string;
    }[],
  ): Promise<void>;
  clearCookies(): Promise<void>;
  close(): Promise<void>;
  newCDPSession(page: Page): Promise<CDPSession>;
  newPage(): Promise<Page>;
  route(url: RouteUrlMatcher, handler: RouteHandler): Promise<void>;
  setOffline(offline: boolean): Promise<void>;
}

export interface Browser extends ClosableBrowser {
  newBrowserCDPSession(): Promise<CDPSession>;
  newContext(options?: BrowserContextOptions): Promise<BrowserContext>;
  newPage(options?: BrowserContextOptions): Promise<Page>;
}

export const chromium: {
  launch(options?: LaunchOptions): Promise<Browser>;
};
