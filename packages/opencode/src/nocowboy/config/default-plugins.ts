// The plugin-default policy is config-foundation plumbing consumed by both the
// project config and the TUI config, so its implementation lives in src/config.
// Kept as a re-export so existing `@/nocowboy/config/default-plugins` callers
// (project config, tests) keep working.
export { NoCowboyDefaultPlugins } from "@/config/default-plugins"
