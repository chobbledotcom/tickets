// effects: pure
/** The shapes of Bunny API answers that more than one client reads. */

import * as v from "valibot";

/** An edge script: its default hostname and the pull zones linked to it. */
export const edgeScriptSchema = v.object({
  DefaultHostname: v.string(),
  LinkedPullZones: v.array(v.object({ Id: v.number() })),
});
