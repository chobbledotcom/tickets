/** The single-attendee target: one person, reached from their own edit page by
 * ticket token. The only target that always means one recipient. */

import {
  decryptPiiBlob,
  getAttendeePiiBlobForToken,
} from "#db/attendees/pii.ts";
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
  loadComposeSummary: async (target, privateKey) => {
    const blob = await getAttendeePiiBlobForToken(target.token);
    if (!blob) return null;
    const email = (
      await decryptPiiBlob(blob, privateKey, false, { cache: false })
    ).email.trim();
    return email ? { attendeeCount: 1, targetLabel: email } : null;
  },
  loadPiiBlobs: async (target) => {
    const blob = await getAttendeePiiBlobForToken(target.token);
    return blob ? [blob] : [];
  },
  logListingId: () => null,
  singleRecipient: true,
  toQuery: (target) => `?attendee=${encodeURIComponent(target.token)}`,
};
