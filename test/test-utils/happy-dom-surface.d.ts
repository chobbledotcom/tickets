/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

/** Narrow `happy-dom` surface used by client DOM unit tests. */

export interface HappyDOM {
  abort(): Promise<void>;
  close(): Promise<void>;
  waitUntilComplete(): Promise<void>;
}

export interface WindowSettings {
  disableCSSFileLoading?: boolean;
  disableIframePageLoading?: boolean;
  disableJavaScriptEvaluation?: boolean;
  disableJavaScriptFileLoading?: boolean;
}

export interface WindowOptions {
  settings?: WindowSettings;
  url?: string;
}

type DomWindowGlobals = Pick<
  typeof globalThis,
  | "CSSStyleSheet"
  | "Event"
  | "HTMLCanvasElement"
  | "HTMLElement"
  | "HTMLFormElement"
  | "HTMLInputElement"
  | "KeyboardEvent"
  | "MessageEvent"
  | "MouseEvent"
  | "MutationObserver"
  | "PointerEvent"
>;

export interface Window extends DomWindowGlobals {
  close(): void;
  dispatchEvent(event: Event): boolean;
  document: Document;
  getSelection(): Selection | null;
  happyDOM: HappyDOM;
  innerHeight: number;
  innerWidth: number;
  localStorage: Storage;
  location: Location;
  open(url?: string | URL, target?: string, features?: string): unknown;
  ResizeObserver: {
    new (callback?: ResizeObserverCallback): ResizeObserver;
    prototype: ResizeObserver;
  };
  sessionStorage: Storage;
}

export declare const Window: {
  new (options?: WindowOptions): Window;
  prototype: Window;
};

export declare const HTMLButtonElement: typeof globalThis.HTMLButtonElement;
export declare const HTMLElement: typeof globalThis.HTMLElement;
