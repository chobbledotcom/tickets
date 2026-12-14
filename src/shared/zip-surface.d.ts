/** Narrow `fflate` surface used by Apple Wallet and backup zip helpers. */

type Zippable = Record<string, Uint8Array>;

export declare function unzipSync(data: Uint8Array): Zippable;

export declare function zipSync(
  data: Zippable,
  opts?: { level?: number },
): Uint8Array;
