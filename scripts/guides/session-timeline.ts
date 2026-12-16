/** Read the timeline a recorded session wrote. The pure schema stays in
 * timeline.ts, so the browser renderer never pulls in filesystem code. */

import { join } from "@std/path";
import { readParsedJson } from "#scripts/read-json.ts";
import { type GuideTimeline, TimelineSchema } from "./timeline.ts";

export const readGuideTimeline = (sessionDir: string): Promise<GuideTimeline> =>
  readParsedJson(join(sessionDir, "timeline.json"), TimelineSchema);
