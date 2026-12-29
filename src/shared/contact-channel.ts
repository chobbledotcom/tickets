// effects: pure
import * as v from "valibot";
import { guardFor } from "#shared/validation/guard.ts";

export const ContactChannelSchema = v.picklist(["email", "sms"]);
export type ContactChannel = v.InferOutput<typeof ContactChannelSchema>;

export const isContactChannel = guardFor(ContactChannelSchema);
