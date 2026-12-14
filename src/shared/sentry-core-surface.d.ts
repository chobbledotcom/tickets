/** Narrow `@sentry/core` surface used by the server error reporter. */

/** @unread-fields provider-input: Deno @ts-types binds Breadcrumb in sentry-sdk.ts. */
interface Breadcrumb {
  message?: string | undefined;
}

/** @unread-fields provider-input: Deno @ts-types binds ErrorEvent in sentry-sdk.ts. */
export interface ErrorEvent {
  breadcrumbs?: Breadcrumb[] | undefined;
  event_id?: string | undefined;
  tags?: Record<string, unknown> | undefined;
}

/** @unread-fields provider-input: Deno @ts-types binds Integration in sentry-sdk.ts. */
export interface Integration {
  name: string;
}

/** @unread-fields provider-input: Deno @ts-types binds Scope in sentry-sdk.ts. */
export interface Scope {
  setClient(client: unknown): void;
  setExtras(extras: Record<string, unknown>): void;
  setFingerprint(fingerprint: string[]): void;
  setLevel(level: string): void;
  setTags(tags: Record<string, string>): void;
  setTransactionName(name?: string): void;
}

/** @unread-fields provider-input: ts-types binds TransportRequest in sentry-sdk.ts. */
interface TransportRequest {
  body: string | Uint8Array;
}

/** @unread-fields provider-input: ts-types binds responses in sentry-sdk.ts. */
export interface TransportMakeRequestResponse {
  headers?: Record<string, string | null>;
  statusCode?: number;
}

/** @unread-fields provider-input: ts-types binds options in sentry-sdk.ts. */
export interface BaseTransportOptions {
  headers?: Record<string, string> | undefined;
  url: string;
}

type Envelope = [
  Record<string, unknown>,
  [Record<string, unknown>, Record<string, unknown>][],
];

/** @unread-fields provider-input: Deno @ts-types binds Transport in sentry-sdk.ts. */
export interface Transport {
  send(envelope: Envelope): PromiseLike<TransportMakeRequestResponse>;
}

type StackLineParser = readonly [number, (line: string) => unknown];
export type StackParser = (stack: string) => unknown[];

export function createStackParser(...parsers: StackLineParser[]): StackParser;

export function createTransport(
  options: BaseTransportOptions,
  makeRequest: (
    request: TransportRequest,
  ) => PromiseLike<TransportMakeRequestResponse>,
): Transport;

export function nodeStackLineParser(): StackLineParser;
