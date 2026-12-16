/**
 * One check for every webhook that its sender signs with a shared secret. A
 * scheme row says where the secret is and how the signatures and the signed
 * time arrive. It also says which bytes the sender signs and how it writes the
 * digest. Each signature is compared in constant time, and the first match
 * ends the check.
 */

import { nowSeconds } from "#shared/now.ts";
import {
  computeHmacSha256,
  hmacToBase64,
  hmacToHex,
  secureCompare,
} from "#shared/payment-crypto.ts";
import { PositiveIntSchema } from "#shared/validation/number.ts";
import { parseOrNull } from "#shared/validation/parse.ts";

/** How a sender writes its HMAC-SHA256 digest. */
type DigestEncoding = "base64" | "hex";

const DIGEST_TEXT: Record<DigestEncoding, (digest: ArrayBuffer) => string> = {
  base64: hmacToBase64,
  hex: hmacToHex,
};

/** The signatures and the signed Unix seconds that one delivery carries, or
 * why its signature header cannot be read. */
export type SignatureParts =
  | {
      readonly ok: true;
      readonly signatures: readonly string[];
      readonly timestamp: string | null;
    }
  | { readonly ok: false; readonly reason: string };

/** The signed time as the sender wrote it, and the seconds it names. */
type SignedTime = { readonly seconds: number; readonly text: string };

/** A sender that signs the delivery time with the body. A delivery whose time
 * is further than `toleranceSeconds` from now is refused. */
type TimedScheme<Delivery> = {
  readonly encoding: DigestEncoding;
  readonly message: (delivery: Delivery, time: SignedTime) => Uint8Array;
  readonly parts: (delivery: Delivery) => SignatureParts;
  readonly secret: () => string;
  readonly toleranceSeconds: number;
};

/** A sender that signs the delivery alone, with one signature. */
type UntimedScheme<Delivery> = {
  readonly encoding: DigestEncoding;
  readonly message: (delivery: Delivery) => Uint8Array;
  readonly secret: () => string;
  readonly signature: (delivery: Delivery) => string;
  readonly toleranceSeconds: null;
};

export type SignedWebhookScheme<Delivery> =
  | TimedScheme<Delivery>
  | UntimedScheme<Delivery>;

/** The facts each refusal carries. */
type SignedWebhookRefusals = {
  readonly malformed: { readonly reason: string };
  readonly mismatch: { readonly expected: string };
  readonly stale: { readonly delta: number; readonly toleranceSeconds: number };
  readonly unconfigured: Readonly<Record<never, never>>;
};

export type RefusalKind = keyof SignedWebhookRefusals;

export type RefusalFacts<Kind extends RefusalKind> =
  SignedWebhookRefusals[Kind];

export type SignedWebhookRefusal<Kind extends RefusalKind = RefusalKind> = {
  [K in Kind]: { readonly kind: K; readonly facts: RefusalFacts<K> };
}[Kind];

type SignedWebhookCheck = SignedWebhookRefusal | { readonly kind: "matched" };

/** The bytes to sign and the signatures to compare with their digest. */
type SignedMessage = {
  readonly kind: "signed";
  readonly message: Uint8Array;
  readonly signatures: readonly string[];
};

type ReadParts = {
  readonly kind: "read";
  readonly signatures: readonly string[];
  readonly time: SignedTime;
};

const malformed = (reason: string): SignedWebhookRefusal<"malformed"> => ({
  facts: { reason },
  kind: "malformed",
});

/** A timed delivery needs a signature and a signed time of whole Unix seconds,
 * written in plain digits. */
const readParts = (
  parts: SignatureParts,
): ReadParts | SignedWebhookRefusal<"malformed"> => {
  if (!parts.ok) return malformed(parts.reason);
  const { signatures, timestamp } = parts;
  if (timestamp === null && signatures.length === 0) {
    return malformed("missing timestamp and signature");
  }
  if (timestamp === null) return malformed("missing timestamp");
  if (signatures.length === 0) return malformed("missing signature");
  const seconds = parseOrNull(PositiveIntSchema, timestamp);
  if (seconds === null) return malformed("invalid timestamp");
  return { kind: "read", signatures, time: { seconds, text: timestamp } };
};

const timedMessage = <Delivery>(
  scheme: TimedScheme<Delivery>,
  delivery: Delivery,
): SignedMessage | SignedWebhookRefusal<"malformed" | "stale"> => {
  const read = readParts(scheme.parts(delivery));
  if (read.kind === "malformed") return read;
  const { toleranceSeconds } = scheme;
  const delta = nowSeconds() - read.time.seconds;
  if (Math.abs(delta) > toleranceSeconds) {
    return { facts: { delta, toleranceSeconds }, kind: "stale" };
  }
  return {
    kind: "signed",
    message: scheme.message(delivery, read.time),
    signatures: read.signatures,
  };
};

/* jscpd:ignore-start -- shared scheme/delivery signature with timedMessage */
const signedMessage = <Delivery>(
  scheme: SignedWebhookScheme<Delivery>,
  delivery: Delivery,
): SignedMessage | SignedWebhookRefusal<"malformed" | "stale"> => {
  /* jscpd:ignore-end */
  if (scheme.toleranceSeconds !== null) return timedMessage(scheme, delivery);
  return {
    kind: "signed",
    message: scheme.message(delivery),
    signatures: [scheme.signature(delivery)],
  };
};

/** Check one delivery against its sender's scheme. */
export const checkSignedWebhook = async <Delivery>(
  scheme: SignedWebhookScheme<Delivery>,
  delivery: Delivery,
): Promise<SignedWebhookCheck> => {
  const secret = scheme.secret();
  if (!secret) return { facts: {}, kind: "unconfigured" };
  const signed = signedMessage(scheme, delivery);
  if (signed.kind !== "signed") return signed;
  const expected = DIGEST_TEXT[scheme.encoding](
    await computeHmacSha256(signed.message, secret),
  );
  const matched = signed.signatures.some((candidate) =>
    secureCompare(candidate, expected),
  );
  if (!matched) return { facts: { expected }, kind: "mismatch" };
  return { kind: "matched" };
};
