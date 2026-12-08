// effects: pure
/**
 * Tracks the lifetime of the current runtime instance.
 *
 * `startMs` is captured when this module is first evaluated. On Bunny Edge
 * Scripting that happens at isolate boot (and at process start in local dev).
 * Module-level state lives for the whole lifetime of the isolate. The reported
 * value grows across every request the isolate serves and resets only when a
 * fresh isolate starts. That gives a cheap, direct measure of edge isolate
 * lifetime.
 */

const startMs = Date.now();

/** Seconds elapsed since the current runtime instance started. */
export const getUptimeSeconds = (): number => (Date.now() - startMs) / 1000;
