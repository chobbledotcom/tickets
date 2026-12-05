/**
 * The attendee page's per-channel contact history loaders: the read-only
 * panel's email/phone records plus the HMAC link to each channel's editor.
 */

import { base64ToBase64Url } from "#crypto/utils.ts";
import {
  type ContactPreferenceRow,
  decodeContactRecordOrRepair,
  hashEmail,
  hashPhone,
} from "#db/contact-preferences.ts";
import { addPageImageUrls } from "#db/image-urls.ts";
import { compact } from "#fp";
import type {
  ContactChannelData,
  ContactRecordsByChannel,
} from "#templates/admin/attendee-page.tsx";
import type { Attendee } from "#types";

/** The hashed email and phone keys of an attendee (null when a channel is blank). */
export type AttendeeContactHashes = {
  readonly emailHash: string | null;
  readonly phoneHash: string | null;
};

/** Hash an attendee's non-blank contact channels once, so contact records and
 * previous bookings share one lookup. */
export const contactHashesForAttendee = async (
  attendee: Pick<Attendee, "email" | "phone">,
): Promise<AttendeeContactHashes> => {
  const [emailHash, phoneHash] = await Promise.all([
    attendee.email.trim() ? hashEmail(attendee.email) : Promise.resolve(null),
    attendee.phone.trim() ? hashPhone(attendee.phone) : Promise.resolve(null),
  ]);
  return { emailHash, phoneHash };
};

/** The non-null hashes in search order. */
export const presentContactHashes = ({
  emailHash,
  phoneHash,
}: AttendeeContactHashes): string[] => compact([emailHash, phoneHash]);

const decodeChannelRecordOrRepair =
  decodeContactRecordOrRepair("contact history");

const decodeChannel = async (
  hash: string | null,
  rowsByHash: ReadonlyMap<string, ContactPreferenceRow>,
  privateKey: CryptoKey,
): Promise<ContactChannelData | null> => {
  if (hash === null) return null;
  const record = await decodeChannelRecordOrRepair(
    hash,
    rowsByHash.get(hash) ?? null,
    privateKey,
  );
  await addPageImageUrls([record.adminNotes]);
  return {
    hashParam: base64ToBase64Url(hash),
    record,
  };
};

/** Decode per-channel contact history from already-loaded preference rows. */
export const decodeContactRecordsFromRows = async (
  hashes: AttendeeContactHashes,
  rowsByHash: ReadonlyMap<string, ContactPreferenceRow>,
  privateKey: CryptoKey,
): Promise<ContactRecordsByChannel> => {
  const [email, phone] = await Promise.all([
    decodeChannel(hashes.emailHash, rowsByHash, privateKey),
    decodeChannel(hashes.phoneHash, rowsByHash, privateKey),
  ]);
  return { email, phone };
};
