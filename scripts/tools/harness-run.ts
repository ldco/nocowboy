#!/usr/bin/env bun
/**
 * Entry point for the memory-capped harness launcher.
 *
 * The policy lives in `packages/opencode/src/nocowboy/harness/launcher.ts` so it
 * is typechecked, unit-tested and audited like the rest of the product; this
 * file only starts it.
 */
import { main } from "../../packages/opencode/src/nocowboy/harness/launcher"

process.exitCode = await main()
