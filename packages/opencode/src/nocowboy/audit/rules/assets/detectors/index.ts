/**
 * Detector dispatch.
 *
 * One map from asset type id to a pure source scanner keeps `scanAssetFile`
 * small and makes a type without a scanner impossible to add silently: the
 * scope test runs every catalog type against its fixtures.
 */

import type { AuditFinding } from "../../../finding"
import type { AssetTypeSpec } from "../types"
import { scanCssFile } from "./css"
import { scanJson, scanToml, scanYaml, scanCi } from "./config-scan"
import { scanHtml } from "./html"
import { scanCompose, scanDockerfile } from "./infra-docker"
import { scanIac, scanObservability, scanSystemd } from "./infra-iac"
import { scanKubernetes } from "./infra-k8s"
import { scanProxy } from "./infra-proxy"
import { scanManifest } from "./manifest"
import { scanMarkdown } from "./markdown"
import { LineIndex, type ScanContext } from "./shared"
import type { TrackedTree } from "../tracked"
import { scanSql } from "./sql"

type Scanner = (context: ScanContext) => AuditFinding[]

const SCANNERS: Readonly<Record<string, Scanner>> = {
  css: scanCssFile,
  html: scanHtml,
  json: scanJson,
  yaml: scanYaml,
  ci: scanCi,
  toml: scanToml,
  markdown: scanMarkdown,
  sql: scanSql,
  docker: scanDockerfile,
  compose: scanCompose,
  kubernetes: scanKubernetes,
  helm: scanKubernetes,
  nginx: scanProxy,
  traefik: scanProxy,
  caddy: scanProxy,
  envoy: scanProxy,
  haproxy: scanProxy,
  terraform: scanIac,
  ansible: scanIac,
  systemd: scanSystemd,
  observability: scanObservability,
  manifest: scanManifest,
}

function scannerFor(type: AssetTypeSpec): Scanner | undefined {
  return SCANNERS[type.id]
}

export function scanAssetFile(
  type: AssetTypeSpec,
  path: string,
  source: string,
  root: string,
  tracked?: TrackedTree,
): AuditFinding[] {
  const scanner = scannerFor(type)
  if (!scanner) return []
  const context: ScanContext = { root, path, source, lines: new LineIndex(source), language: type.language, ...(tracked ? { tracked } : {}) }
  return scanner(context)
}

export { scanCssProject, type CssSource, type CssUsageCorpus } from "./css-project"
export { imagePinned } from "./infra-docker"
export { jsonDuplicateKeys, tomlDuplicateKeys, yamlDuplicateKeys, type DuplicateKey } from "./config-keys"
export { ASSET_REPRO, ASSET_RULE_VERSION, LineIndex, assetFinding } from "./shared"
