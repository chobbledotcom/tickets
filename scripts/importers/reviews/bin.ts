#!/usr/bin/env -S deno run --env-file --allow-env --allow-read --allow-net

import { main } from "#scripts/importers/reviews/main.ts";

Deno.exit(await main(Deno.args));
