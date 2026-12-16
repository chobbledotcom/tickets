#!/usr/bin/env -S deno run --env-file --allow-env --allow-read --allow-write --allow-run --allow-net

import { join } from "@std/path";
import { runDenoScript } from "#scripts/script-runner.ts";
import { BUNDLE_PATH, runDeployEdge } from "./deploy-edge-lib.ts";
import { fetchText } from "./fetch-text.ts";
import { projectRoot } from "./project-root.ts";
import { runBuildEdge } from "./run-build-edge.ts";

const bundlePath = join(projectRoot, BUNDLE_PATH);

await runDenoScript((io) =>
  runDeployEdge({
    ...io,
    bundlePath,
    cwd: projectRoot,
    fetchText,
    readTextFile: (path) => Deno.readTextFile(path),
    runBuildEdge,
  }),
);
