import HomeFooter from "@/nocowboy/cli/cmd/tui/feature-plugins/home/footer"
import HomeTips from "@/nocowboy/cli/cmd/tui/feature-plugins/home/tips"
import HomeOnboarding from "@/nocowboy/plugins/home-onboarding"
import KiloAttention from "@/nocowboy/plugins/attention"
import KiloSidebarFooter from "@/nocowboy/plugins/sidebar-footer"
import KiloSidebarAgents from "@/nocowboy/plugins/sidebar-agents"
import KiloSidebarBackgroundProcesses from "@/nocowboy/plugins/sidebar-background-processes"
import KiloSidebarIndexing from "@/nocowboy/plugins/sidebar-indexing"
import KiloSidebarPr from "@/nocowboy/plugins/sidebar-pr"
import KiloSidebarUsage from "@/nocowboy/plugins/sidebar-usage"
import KiloSidebarRoadmap from "@/nocowboy/plugins/sidebar-roadmap"
import SidebarContext from "@/nocowboy/cli/cmd/tui/feature-plugins/sidebar/context"
import SidebarMcp from "@/nocowboy/cli/cmd/tui/feature-plugins/sidebar/mcp"
import SidebarLsp from "@/nocowboy/cli/cmd/tui/feature-plugins/sidebar/lsp"
import SidebarTodo from "@/nocowboy/cli/cmd/tui/feature-plugins/sidebar/todo"
import SidebarFiles from "@/nocowboy/cli/cmd/tui/feature-plugins/sidebar/files"
import SidebarFooter from "@/nocowboy/cli/cmd/tui/feature-plugins/sidebar/footer"
import PluginManager from "@/nocowboy/cli/cmd/tui/feature-plugins/system/plugins"
import Notifications from "@/nocowboy/cli/cmd/tui/feature-plugins/system/notifications"
import SessionV2Debug from "@/nocowboy/cli/cmd/tui/feature-plugins/system/session-v2"
import WhichKey from "@/nocowboy/cli/cmd/tui/feature-plugins/system/which-key"
import type { InternalTuiPlugin } from "@tui/plugin/runtime"
import type { RuntimeFlags } from "@/effect/runtime-flags"

export type { InternalTuiPlugin }

export function internalTuiPlugins(flags: Pick<RuntimeFlags.Info, "experimentalEventSystem">): InternalTuiPlugin[] {
  return [
    HomeOnboarding,
    KiloAttention,
    KiloSidebarFooter,
    KiloSidebarAgents,
    KiloSidebarBackgroundProcesses,
    KiloSidebarIndexing,
    KiloSidebarPr,
    KiloSidebarUsage,
    KiloSidebarRoadmap,
    HomeFooter,
    HomeTips,
    SidebarContext,
    SidebarMcp,
    SidebarLsp,
    SidebarTodo,
    SidebarFiles,
    SidebarFooter,
    Notifications,
    PluginManager,
    WhichKey,
    ...(flags.experimentalEventSystem ? [SessionV2Debug] : []),
  ]
}
