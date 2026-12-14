/** Narrow `fflate` surface used by Apple Wallet and backup zip helpers. */

export type Zippable = Record<string, Uint8Array>;

export function unzipSync(data: Uint8Array): Zippable;

export function zipSync(data: Zippable, opts?: { level?: number }): Uint8Array;
