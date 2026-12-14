/** Narrow `@sentry/deno` surface used by the server error reporter and tests. */

import type {
  BaseTransportOptions,
  ErrorEvent,
  Integration,
  Scope,
  StackParser,
  Transport,
  TransportMakeRequestResponse,
} from "./sentry-core-surface.d.ts";

export type { ErrorEvent } from "./sentry-core-surface.d.ts";

interface DenoClientOptions {
  beforeSend?: ((event: ErrorEvent) => ErrorEvent | null) | undefined;
  dsn?: string | undefined;
  integrations?: Integration[] | undefined;
  release?: string | undefined;
  stackParser?: StackParser | undefined;
  tracesSampleRate?: number | undefined;
  transport?: ((options: BaseTransportOptions) => Transport) | undefined;
}

/** @unread-fields provider-input: Deno @ts-types binds DenoClient in sentry-sdk.ts. */
export declare class DenoClient {
  constructor(options: DenoClientOptions);
  emit(
    hook: "afterSendEvent",
    event: ErrorEvent,
    sendResponse: TransportMakeRequestResponse,
  ): void;
  getOptions(): DenoClientOptions;
  getTransport(): Transport | undefined;
  init(): void;
  on(
    hook: "afterSendEvent",
    callback: (
      event: ErrorEvent,
      sendResponse: TransportMakeRequestResponse,
    ) => void,
  ): () => void;
  on(
    hook: "beforeSendEvent",
    callback: (event: ErrorEvent) => void,
  ): () => void;
}

interface CaptureContext {
  level?: string | undefined;
  tags?: Record<string, string> | undefined;
}

export function breadcrumbsIntegration(options?: {
  console?: boolean;
  fetch?: boolean;
  sentry?: boolean;
}): Integration;

export function captureException(
  exception: unknown,
  hint?: ((scope: Scope) => Scope) | CaptureContext,
): string;

export function captureMessage(
  message: string,
  captureContext?: (scope: Scope) => Scope,
): string;

export function flush(timeout?: number): Promise<boolean>;
export function getClient(): DenoClient | undefined;
export function getCurrentScope(): Scope;
export function getGlobalScope(): Scope;
export function getIsolationScope(): Scope;
export function isInitialized(): boolean;
export function linkedErrorsIntegration(): Integration;
