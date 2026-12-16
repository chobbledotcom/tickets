/**
 * Build one tutorial video from start to finish: check the evidence anchors,
 * record the real site, render the three.js scene, encode the MP4, and write the
 * committed freshness baseline. A failed build leaves the previous video in
 * place, because the new work happens in a temporary directory.
 */

import { join } from "@std/path";
import {
  failAfterCleanups,
  removeIfPresent,
  removeTreeIfPresent,
} from "#scripts/cleanup.ts";
import { pathExists } from "#scripts/not-found.ts";
import { removeTree } from "#scripts/process.ts";
import { projectRoot } from "#scripts/project-root.ts";
import { writeJsonFile } from "#scripts/read-json.ts";
import type { EvidenceManifest } from "#scripts/specs/evidence/schema.ts";
import {
  type GuideFreshnessBaseline,
  parseGuideFreshnessBaseline,
} from "./baseline.ts";
import { copyPosterFrame, encodeFrames } from "./encode.ts";
import {
  EVIDENCE_MANIFEST,
  evidenceFingerprints,
  readEvidenceManifest,
} from "./evidence.ts";
import { type GuideGitState, guideGitState } from "./git.ts";
import { recordGuideSession } from "./record/run.ts";
import { renderGuideFromSession } from "./render/run.ts";
import { readGuideTimeline } from "./session-timeline.ts";
import {
  type GuideStoryboard,
  parseGuideStoryboard,
  storyboardEvidence,
} from "./storyboard.ts";
import { guideStoryboard } from "./storyboards/index.ts";
import type { GuideTimeline } from "./timeline.ts";

const REPORTS = join(projectRoot, "reports", "guides");
const GUIDES = join(projectRoot, "guides");

const withGuideLock = async <T>(
  slug: string,
  run: () => Promise<T>,
): Promise<T> => {
  await Deno.mkdir(REPORTS, { recursive: true });
  const path = join(REPORTS, `.${slug}.lock`);
  if (await pathExists(path)) {
    throw new Error(
      `Another build is recording ${slug}. Remove ${path} if no build is running.`,
    );
  }
  await Deno.writeTextFile(path, `${Deno.pid}\n`, { createNew: true });
  try {
    return await run();
  } finally {
    await removeIfPresent(path);
  }
};

const publish = async (tempDir: string, finalDir: string): Promise<void> => {
  const backup = `${finalDir}.backup-${crypto.randomUUID()}`;
  const hadFinal = await pathExists(finalDir);
  if (hadFinal) await Deno.rename(finalDir, backup);
  try {
    await Deno.rename(tempDir, finalDir);
  } catch (error) {
    await failAfterCleanups(
      error,
      hadFinal ? [() => Deno.rename(backup, finalDir)] : [],
    );
  }
  if (hadFinal) await removeTreeIfPresent(backup);
};

export interface RecordGuideOptions {
  allowDirty: boolean;
  fromSession?: string;
  keepFrames: boolean;
  keepSession: boolean;
  slug: string;
}

export interface RecordGuideResult {
  baselineWritten: boolean;
  durationMs: number;
  frameCount: number;
  guideDir: string;
  video: string;
}

interface PreparedGuide {
  current: Record<string, string>;
  git: GuideGitState;
  manifest: EvidenceManifest;
  storyboard: GuideStoryboard;
}

interface RenderedGuide {
  frameCount: number;
  framesDir: string;
  sessionDir: string;
  timeline: GuideTimeline;
  videoPath: string;
}

const prepareGuide = async (
  options: RecordGuideOptions,
): Promise<PreparedGuide> => {
  const storyboard = parseGuideStoryboard(guideStoryboard(options.slug));
  const git = await guideGitState();
  if (git.dirty && !options.allowDirty) {
    throw new Error(
      "The worktree is dirty. Commit or clean it, or pass --allow-dirty to build without updating the baseline.",
    );
  }
  const manifest = await readEvidenceManifest(EVIDENCE_MANIFEST);
  const current = await evidenceFingerprints(
    manifest,
    EVIDENCE_MANIFEST,
    storyboardEvidence(storyboard),
  );
  return { current, git, manifest, storyboard };
};

/** Record (or load) the session, draw every timeline frame, and hand the
 * sequence to ffmpeg in the caller's temporary directory. */
const recordAndEncode = async (
  tempDir: string,
  storyboard: GuideStoryboard,
  fromSession: string | undefined,
): Promise<RenderedGuide> => {
  const sessionDir = fromSession ?? join(tempDir, "session");
  const timeline =
    fromSession === undefined
      ? await recordGuideSession(storyboard, sessionDir)
      : await readGuideTimeline(fromSession);
  const framesDir = join(tempDir, "frames");
  const rendered = await renderGuideFromSession(sessionDir, framesDir);
  const videoPath = join(tempDir, "guide.mp4");
  await encodeFrames({
    fps: timeline.viewport.fps,
    framesDir,
    outputPath: videoPath,
  });
  return {
    frameCount: rendered.frameCount,
    framesDir,
    sessionDir,
    timeline,
    videoPath,
  };
};

const buildVideo = async (
  options: RecordGuideOptions,
  prepared: PreparedGuide,
  tempDir: string,
): Promise<RenderedGuide> => {
  const built = await recordAndEncode(
    tempDir,
    prepared.storyboard,
    options.fromSession,
  );
  await copyPosterFrame(
    built.framesDir,
    join(tempDir, "poster.png"),
    built.frameCount,
  );
  return built;
};

const guideName = (
  prepared: PreparedGuide,
): { slug: string; title: string } => ({
  slug: prepared.storyboard.slug,
  title: prepared.storyboard.title,
});

const baselineFor = (prepared: PreparedGuide): GuideFreshnessBaseline =>
  parseGuideFreshnessBaseline({
    anchors: prepared.current,
    recordedCommit: prepared.git.commit,
    schemaVersion: 2,
  });

const writeGuideManifest = (
  tempDir: string,
  prepared: PreparedGuide,
  built: RenderedGuide,
): Promise<void> =>
  writeJsonFile(join(tempDir, "manifest.json"), {
    commit: prepared.git.commit,
    durationMs: built.timeline.durationMs,
    evidenceCommit: prepared.manifest.app.commit,
    fps: built.timeline.viewport.fps,
    frameCount: built.frameCount,
    guide: guideName(prepared),
    poster: "poster.png",
    schemaVersion: 1,
    video: "guide.mp4",
  });

const writeBaseline = async (
  prepared: PreparedGuide,
  baseline: GuideFreshnessBaseline,
): Promise<void> => {
  const baselineDir = join(GUIDES, prepared.storyboard.slug);
  await Deno.mkdir(baselineDir, { recursive: true });
  await writeJsonFile(join(baselineDir, "freshness.json"), baseline);
};

const removeIntermediates = async (
  options: RecordGuideOptions,
  built: RenderedGuide,
): Promise<void> => {
  if (!options.keepFrames) {
    await removeTree(built.framesDir);
  }
  if (!options.keepSession && !options.fromSession) {
    await removeTree(built.sessionDir);
  }
};

/** A temporary directory under `reports/` for one build's intermediates. */
const makeReportTempDir = async (name: string): Promise<string> => {
  await Deno.mkdir(REPORTS, { recursive: true });
  return await Deno.makeTempDir({ dir: REPORTS, prefix: `.${name}-` });
};

const buildGuide = async (
  options: RecordGuideOptions,
): Promise<RecordGuideResult> => {
  const prepared = await prepareGuide(options);
  const tempDir = await makeReportTempDir(options.slug);
  try {
    const built = await buildVideo(options, prepared, tempDir);
    await writeGuideManifest(tempDir, prepared, built);
    await removeIntermediates(options, built);
    const finalDir = join(REPORTS, prepared.storyboard.slug);
    await publish(tempDir, finalDir);
    const baselineWritten = !prepared.git.dirty;
    if (baselineWritten) await writeBaseline(prepared, baselineFor(prepared));
    return {
      baselineWritten,
      durationMs: built.timeline.durationMs,
      frameCount: built.frameCount,
      guideDir: finalDir,
      video: join(finalDir, "guide.mp4"),
    };
  } catch (error) {
    return await failAfterCleanups(error, [() => removeTreeIfPresent(tempDir)]);
  }
};

export const recordGuide = (
  options: RecordGuideOptions,
): Promise<RecordGuideResult> =>
  withGuideLock(options.slug, () => buildGuide(options));

/** Render one guide and return the MP4 bytes. This is the render half of a
 * publish run: it writes nothing into `reports/` and never touches the
 * freshness baseline, so the CDN step owns the upload and the name. */
export const guideVideoBytes = async (options: {
  fromSession?: string | undefined;
  slug: string;
}): Promise<Uint8Array> => {
  const storyboard = parseGuideStoryboard(guideStoryboard(options.slug));
  const tempDir = await makeReportTempDir(`${options.slug}-video`);
  try {
    const { videoPath } = await recordAndEncode(
      tempDir,
      storyboard,
      options.fromSession,
    );
    const bytes = await Deno.readFile(videoPath);
    if (bytes.length === 0) {
      throw new Error(`The rendered video for ${options.slug} was empty`);
    }
    return bytes;
  } finally {
    await removeTreeIfPresent(tempDir);
  }
};
