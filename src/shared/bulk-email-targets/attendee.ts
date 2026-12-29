/** The single-attendee target: one person, reached from their own edit page by
 * ticket token. The only target that always means one recipient. */

import {
  attendeePiiBlobPart,
  decryptPiiBlob,
  getAttendeePiiBlobForToken,
} from "#db/attendees/pii.ts";
import { projectPart } from "#db/fill-together.ts";
import {
  type AttendeeTarget,
  fixedControl,
  rawFieldReaders,
  type TargetSpec,
} from "./types.ts";

/** Build an attendee target from a (non-empty) ticket token. */
const attendeeTargetFromRaw = (token: string): AttendeeTarget => ({
  kind: "attendee",
  token,
});

export const attendeeSpec: TargetSpec<AttendeeTarget> = {
  composeControl: (target) => fixedControl("attendee", target.token),
  composeCopy: {
    heading: "Email an attendee",
    intro:
      "Send a one-off email to this attendee. Write your message in Markdown, then preview before sending.",
  },
  describe: (_target, recipients) => ({
    targetLabel: recipients[0] ?? "the selected attendee",
  }),
  ...rawFieldReaders(attendeeTargetFromRaw, {
    form: "attendee",
    query: "attendee",
  }),
  composeSummaryPart: async (target, privateKey) =>
    projectPart(await attendeePiiBlobPart(target.token), async (blob) => {
      if (!blob) return null;
      const pii = await decryptPiiBlob(blob, privateKey, { cache: false });
      const email = pii.email.trim();
      return email ? { attendeeCount: 1, targetLabel: email } : null;
    }),
  loadPiiBlobs: async (target) => {
    const blob = await getAttendeePiiBlobForToken(target.token);
    return blob ? [blob] : [];
  },
  logListingId: () => null,
  singleRecipient: true,
  toQuery: (target) => `?attendee=${encodeURIComponent(target.token)}`,
};
