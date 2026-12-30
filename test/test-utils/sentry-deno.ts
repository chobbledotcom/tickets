// @ts-types="../../src/shared/sentry-deno-surface.d.ts"
export {
  DenoClient,
  type ErrorEvent,
  getClient,
  getCurrentScope,
  getGlobalScope,
  getIsolationScope,
} from "@sentry/deno";
