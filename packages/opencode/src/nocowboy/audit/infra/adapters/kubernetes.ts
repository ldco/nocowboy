/**
 * Kubernetes / Helm / Kustomize adapter.
 *
 * Manifests are read as YAML documents. For every workload the adapter checks
 * the pod security baseline (non-root, no privileged container, no hostPath),
 * resource bounds, probes, literal secrets in `env`, image tags, cluster-admin
 * bindings, wildcard RBAC and the presence of a NetworkPolicy. A missing
 * NetworkPolicy is a topology finding: the workload is reachable from every pod
 * until a policy selects it.
 *
 * The parser is a structural read, not a YAML library: the harness has no YAML
 * dependency and a malformed manifest must be reported, not crash the audit.
 */

import type { AuditFinding } from "../../finding"
import { lineAt } from "../../contract/text"
import { normalizePath } from "../../contract/domain/source"
import { INFRA_RULE_IDS } from "../rules"
import { infraFinding } from "../checks"
import type { InfraAdapter, InfraFile } from "../types"
import { isHelmFile, isKubernetesFile, isKustomizeFile } from "../detect"

const WORKLOAD_KINDS = new Set(["Pod", "Deployment", "StatefulSet", "DaemonSet", "ReplicaSet", "Job", "CronJob"])
const SECRET_ENV_NAME = /(?:PASSWORD|SECRET|TOKEN|API_KEY|ACCESS_KEY|PRIVATE_KEY|CREDENTIAL)/i

interface Document {
  source: string
  /** 1-based line of the document's first line in the manifest. */
  startLine: number
}

function splitDocuments(source: string): Document[] {
  const lines = source.split("\n")
  const documents: Document[] = []
  let current: string[] = []
  let start = 1
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? ""
    if (/^---\s*$/.test(line)) {
      if (current.length > 0) documents.push({ source: current.join("\n"), startLine: start })
      current = []
      start = index + 2
      continue
    }
    if (current.length === 0) start = index + 1
    current.push(line)
  }
  if (current.length > 0) documents.push({ source: current.join("\n"), startLine: start })
  return documents
}

function docKind(document: Document): string | undefined {
  return document.source.match(/^\s*kind\s*:\s*["']?([A-Za-z]+)["']?\s*$/m)?.[1]
}

function docLine(document: Document, index: number): number {
  return document.startLine + lineAt(document.source, Math.max(0, index)) - 1
}

function imageTagFinding(
  filePath: string,
  document: Document,
  image: string,
  index: number,
  findings: AuditFinding[],
): void {
  if (image.includes("@sha256:")) return
  if (image.includes("$")) return
  const slash = image.lastIndexOf("/")
  const colon = image.lastIndexOf(":")
  const tag = colon > slash ? image.slice(colon + 1) : undefined
  if (tag && tag.toLowerCase() !== "latest") return
  findings.push(
    infraFinding({
      ruleId: INFRA_RULE_IDS.kubernetes.latestTag,
      path: filePath,
      line: docLine(document, index),
      message: tag ? `container image ${image} uses the mutable latest tag` : `container image ${image} has no tag`,
      evidence: [`image: ${image}`, tag ? "tag: latest" : "tag: missing", "pin the digest or an immutable version"],
      symbol: `image:${image}`,
    }),
  )
}

function workloadFindings(file: InfraFile, document: Document, kind: string, findings: AuditFinding[]): boolean {
  if (!WORKLOAD_KINDS.has(kind)) return false
  const source = document.source

  for (const hit of source.matchAll(/^\s*image\s*:\s*["']?(\S+)["']?\s*$/gm)) {
    imageTagFinding(file.path, document, hit[1] ?? "", hittingIndex(hit), findings)
  }

  for (const hit of source.matchAll(/^\s*privileged\s*:\s*true\s*$/gm)) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.kubernetes.privilegedContainer,
        path: file.path,
        line: docLine(document, hittingIndex(hit)),
        message: "a pod runs a privileged container",
        evidence: ["privileged: true", "a privileged container can escape to the node"],
        symbol: `privileged:${docLine(document, hittingIndex(hit))}`,
        severity: "error",
      }),
    )
  }

  if (!/^\s*runAsNonRoot\s*:\s*true\s*$/m.test(source)) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.kubernetes.runAsRoot,
        path: file.path,
        line: document.startLine,
        message: `${kind} does not require runAsNonRoot`,
        evidence: ["securityContext.runAsNonRoot is not true", "set runAsNonRoot: true and runAsUser > 0"],
        symbol: `run-as-root:${file.path}:${document.startLine}`,
      }),
    )
  }

  if (!/^\s*resources\s*:/m.test(source)) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.kubernetes.missingResources,
        path: file.path,
        line: document.startLine,
        message: `${kind} declares no resource requests or limits`,
        evidence: ["no resources block", "an unbounded pod can starve the node and evict neighbours"],
        symbol: `resources:${file.path}:${document.startLine}`,
      }),
    )
  }

  if (!/^\s*readinessProbe\s*:/m.test(source) && !/^\s*livenessProbe\s*:/m.test(source)) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.kubernetes.missingProbes,
        path: file.path,
        line: document.startLine,
        message: `${kind} declares no readiness or liveness probe`,
        evidence: ["no readinessProbe/livenessProbe", "traffic is sent to a pod before it is ready"],
        symbol: `probes:${file.path}:${document.startLine}`,
      }),
    )
  }

  for (const hit of source.matchAll(/^\s*hostPath\s*:\s*["']?([^"'\n]+)["']?\s*$/gm)) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.kubernetes.hostPath,
        path: file.path,
        line: docLine(document, hittingIndex(hit)),
        message: `hostPath volume exposes ${hit[1]?.trim() ?? "a host path"}`,
        evidence: [`hostPath: ${hit[1]?.trim() ?? ""}`, "hostPath gives the pod access to the node filesystem"],
        symbol: `hostPath:${hit[1]?.trim() ?? ""}`,
      }),
    )
  }

  const envPattern = /^\s*-\s*name\s*:\s*["']?([A-Za-z_][A-Za-z0-9_]*)["']?\s*\n\s*value\s*:\s*["']?([^"'\n$]{6,})["']?\s*$/gm
  for (const hit of source.matchAll(envPattern)) {
    const name = hit[1] ?? ""
    if (!SECRET_ENV_NAME.test(name)) continue
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.kubernetes.secretInEnv,
        path: file.path,
        line: docLine(document, hittingIndex(hit)),
        message: `secret ${name} is stored as a literal env value`,
        evidence: [`${name}: value is a plain string`, "use valueFrom.secretKeyRef so the value is not in the manifest"],
        symbol: `secret-env:${name}`,
        severity: "error",
      }),
    )
  }
  return true
}

function hittingIndex(match: { index?: number }): number {
  return match.index ?? 0
}

function rbacFindings(file: InfraFile, document: Document, kind: string, findings: AuditFinding[]): void {
  if (kind === "RoleBinding" || kind === "ClusterRoleBinding") {
    const clusterAdmin = document.source.match(/^\s*name\s*:\s*cluster-admin\s*$/m)
    if (clusterAdmin) {
      findings.push(
        infraFinding({
          ruleId: INFRA_RULE_IDS.kubernetes.clusterAdminBinding,
          path: file.path,
          line: docLine(document, hittingIndex(clusterAdmin)),
          message: `${kind} grants cluster-admin`,
          evidence: ["roleRef.name: cluster-admin", "bind a least-privilege Role instead"],
          symbol: `cluster-admin:${file.path}:${document.startLine}`,
          severity: "error",
        }),
      )
    }
  }
  if (kind === "ClusterRole" && /resources\s*:\s*(?:\n\s*-\s*["']?\*["']?)/m.test(document.source) && /verbs\s*:\s*(?:\n\s*-\s*["']?\*["']?)/m.test(document.source)) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.kubernetes.wildcardRbac,
        path: file.path,
        line: document.startLine,
        message: "ClusterRole grants wildcard resources and verbs",
        evidence: ["resources: * and verbs: *", "list the API groups and verbs the controller needs"],
        symbol: `wildcard-rbac:${file.path}:${document.startLine}`,
        severity: "error",
      }),
    )
  }
}

export const KUBERNETES_ADAPTER: InfraAdapter = {
  id: "kubernetes",
  title: "Kubernetes / Helm / Kustomize",
  category: "orchestration",
  tools: ["kubernetes", "helm", "kustomize"],
  matches: (file) => isKubernetesFile(file) || isHelmFile(file) || isKustomizeFile(file),
  analyze: analyzeKubernetesFiles,
  conformance: {
    defect: [
      {
        path: "deployment.yaml",
        source: [
          "apiVersion: apps/v1",
          "kind: Deployment",
          "metadata:",
          "  name: api",
          "spec:",
          "  template:",
          "    spec:",
          "      containers:",
          "        - name: api",
          "          image: registry.example.com/api:latest",
          "          securityContext:",
          "            privileged: true",
          "          env:",
          "            - name: API_TOKEN",
          "              value: abcdef123456",
          "      volumes:",
          "        - name: host",
          "          hostPath:",
          "            path: /var/run",
          "",
        ].join("\n"),
      },
      {
        path: "rbac.yaml",
        source: [
          "apiVersion: rbac.authorization.k8s.io/v1",
          "kind: ClusterRoleBinding",
          "metadata:",
          "  name: api-admin",
          "roleRef:",
          "  kind: ClusterRole",
          "  name: cluster-admin",
          "",
        ].join("\n"),
      },
    ],
    clean: [
      {
        path: "deployment.yaml",
        source: [
          "apiVersion: apps/v1",
          "kind: Deployment",
          "metadata:",
          "  name: api",
          "spec:",
          "  template:",
          "    spec:",
          "      securityContext:",
          "        runAsNonRoot: true",
          "      containers:",
          "        - name: api",
          "          image: registry.example.com/api@sha256:2222222222222222222222222222222222222222222222222222222222222222",
          "          resources:",
          "            requests:",
          "              cpu: 100m",
          "            limits:",
          "              cpu: 500m",
          "          readinessProbe:",
          "            httpGet:",
          "              path: /health",
          "              port: 3000",
          "          livenessProbe:",
          "            httpGet:",
          "              path: /health",
          "              port: 3000",
          "          env:",
          "            - name: API_TOKEN",
          "              valueFrom:",
          "                secretKeyRef:",
          "                  name: api",
          "                  key: token",
          "",
        ].join("\n"),
      },
      {
        path: "networkpolicy.yaml",
        source: [
          "apiVersion: networking.k8s.io/v1",
          "kind: NetworkPolicy",
          "metadata:",
          "  name: api",
          "spec:",
          "  podSelector:",
          "    matchLabels:",
          "      app: api",
          "  policyTypes:",
          "    - Ingress",
          "",
        ].join("\n"),
      },
    ],
  },
}

function analyzeKubernetesFiles(files: readonly InfraFile[]): AuditFinding[] {
  const manifests = files.filter((file) => isKubernetesFile(file) || isHelmFile(file) || isKustomizeFile(file))
  const findings: AuditFinding[] = []
  let workload: { path: string; startLine: number } | undefined
  let hasNetworkPolicy = false
  for (const file of manifests) {
    for (const document of splitDocuments(file.source)) {
      const kind = docKind(document)
      if (!kind) continue
      if (kind === "NetworkPolicy") hasNetworkPolicy = true
      if (workloadFindings(file, document, kind, findings) && !workload) {
        workload = { path: normalizePath(file.path), startLine: document.startLine }
      }
      rbacFindings(file, document, kind, findings)
    }
  }
  if (workload && !hasNetworkPolicy) {
    findings.push(
      infraFinding({
        ruleId: INFRA_RULE_IDS.kubernetes.missingNetworkPolicy,
        path: workload.path,
        line: workload.startLine,
        message: "workloads are deployed with no NetworkPolicy",
        evidence: ["no NetworkPolicy across the manifests", "every pod can reach every other pod by default"],
        symbol: `network-policy:${workload.path}`,
        severity: "info",
      }),
    )
  }
  return findings
}
