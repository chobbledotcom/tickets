/**
 * Bunny Edge smoke test: is node:crypto available on the edge sandbox, is its
 * AES-256-GCM output interoperable with crypto.subtle, and how much faster is it?
 *
 * Deploy this as a standalone Bunny Edge Script and hit any URL. It returns JSON.
 * It never imports node:crypto at module load (dynamic import in a try/catch) so
 * a blocked/absent module reports a result instead of failing the deploy.
 */

import * as BunnySDK from "@bunny.net/edgescript-sdk";

type Bytes = Uint8Array<ArrayBuffer>;

// This file is uploaded directly, so its byte join must stay local.
const concatBytes = (...parts: Uint8Array[]): Bytes => {
  const size = parts.reduce((total, part) => total + part.byteLength, 0);
  const bytes = new Uint8Array(size);
  parts.reduce((offset, part) => {
    // single-assignment-ignore: copies byte chunks into output typed array
    bytes.set(part, offset);
    return offset + part.byteLength;
  }, 0);
  return bytes;
};

const KEY: Bytes = crypto.getRandomValues(new Uint8Array(32));
const SAMPLE = "attendee-pii-value-12345@example.com";
const ITERS = 2000;

/** A fresh random 12-byte AES-GCM nonce. */
const randomIv = (): Bytes => crypto.getRandomValues(new Uint8Array(12));

/** Run `body` ITERS times and return the elapsed milliseconds. */
const timeLoop = async (body: () => Promise<void> | void): Promise<number> => {
  const iterations = Array.from({ length: ITERS });
  const t0 = performance.now();
  for (const _ of iterations) await body();
  return performance.now() - t0;
};

// --- crypto.subtle (current approach) ---
const subtleKey = await crypto.subtle.importKey(
  "raw",
  KEY,
  { name: "AES-GCM" },
  false,
  ["encrypt", "decrypt"],
);
const subtleEnc = async (pt: Bytes) => {
  const iv = randomIv();
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ iv, name: "AES-GCM" }, subtleKey, pt),
  );
  return { ct, iv }; // ct has the 16-byte GCM tag appended (WebCrypto layout)
};
const subtleDec = async (iv: Bytes, ct: Bytes) =>
  new Uint8Array(
    await crypto.subtle.decrypt({ iv, name: "AES-GCM" }, subtleKey, ct),
  );

type Result = Record<string, unknown>;

const loadNodeCrypto = async (): Promise<
  { nc: typeof import("node:crypto"); ok: true } | { ok: false; result: Result }
> => {
  try {
    return { nc: await import("node:crypto"), ok: true };
  } catch (e) {
    return {
      ok: false,
      result: {
        error: String(e),
        nodeCryptoLoaded: false,
        verdict:
          "node:crypto NOT available on this edge runtime — stay on crypto.subtle",
      },
    };
  }
};

const run = async (): Promise<Result> => {
  // 1) Can we even load node:crypto on this runtime?
  const loaded = await loadNodeCrypto();
  if (!loaded.ok) return loaded.result;
  const { nc } = loaded;
  const base: Result = {
    createCipheriv: typeof nc.createCipheriv,
    nodeCryptoLoaded: true,
  };

  // node:crypto helpers — match WebCrypto layout (tag appended to ciphertext)
  const nodeEnc = (pt: Bytes) => {
    const iv = randomIv();
    const c = nc.createCipheriv("aes-256-gcm", KEY, iv);
    const ct = concatBytes(c.update(pt), c.final(), c.getAuthTag());
    return { ct, iv };
  };
  const nodeDec = (iv: Bytes, ct: Bytes) => {
    const tag = ct.subarray(ct.length - 16);
    const body = ct.subarray(0, ct.length - 16);
    const d = nc.createDecipheriv("aes-256-gcm", KEY, iv);
    d.setAuthTag(tag);
    return concatBytes(d.update(body), d.final());
  };

  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const pt = enc.encode(SAMPLE);

  try {
    // 2) node round-trips itself
    const a = nodeEnc(pt);
    const nodeRoundTrip = dec.decode(nodeDec(a.iv, a.ct)) === SAMPLE;

    // 3) Interop both directions — proves existing subtle data stays decryptable
    const s = await subtleEnc(pt);
    const nodeDecryptsSubtle = dec.decode(nodeDec(s.iv, s.ct)) === SAMPLE;
    const n = nodeEnc(pt);
    const subtleDecryptsNode =
      dec.decode(await subtleDec(n.iv, n.ct)) === SAMPLE;

    // 4) Micro-bench (small payload, the hot path)
    const subtleMs = await timeLoop(async () => {
      const x = await subtleEnc(pt);
      await subtleDec(x.iv, x.ct);
    });
    const nodeMs = await timeLoop(() => {
      const x = nodeEnc(pt);
      nodeDec(x.iv, x.ct);
    });

    const nodeSpeedup = +(subtleMs / nodeMs).toFixed(2);
    const interopOk = nodeRoundTrip && nodeDecryptsSubtle && subtleDecryptsNode;
    return {
      ...base,
      iterations: ITERS,
      node_speedup: nodeSpeedup,
      node_us_per_op: +((nodeMs * 1000) / ITERS).toFixed(2),
      nodeDecryptsSubtle,
      nodeRoundTrip,
      subtle_us_per_op: +((subtleMs * 1000) / ITERS).toFixed(2),
      subtleDecryptsNode,
      verdict: interopOk
        ? `node:crypto works and is interoperable — ~${nodeSpeedup}x faster on small payloads`
        : "node:crypto loaded but interop FAILED — do not swap",
    };
  } catch (e) {
    return {
      ...base,
      benchError: String(e),
      verdict:
        "node:crypto loaded but threw at runtime — stay on crypto.subtle",
    };
  }
};

BunnySDK.net.http.serve(async (): Promise<Response> => {
  const result = await run();
  return new Response(JSON.stringify(result, null, 2), {
    headers: { "content-type": "application/json" },
  });
});
