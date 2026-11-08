/**
 * Observability adapters: Prometheus and the OpenTelemetry Collector.
 *
 * The deterministic share is the config that leaks or fails silently: a scrape
 * over plain HTTP, a literal credential, no alerting rule, an insecure OTLP
 * exporter, a receiver without TLS, a literal collector credential, and a
 * pipeline with no PII-redaction processor. Retention is a command-line flag
 * and Grafana/Loki stay detected-but-unchecked until they gain adapters.
 */

import { createConfigAdapter } from "../config-adapter"
import { INFRA_RULE_IDS } from "../rules"
import type { InfraAdapter } from "../types"
import { isOtelFile, isPrometheusFile } from "../detect"

export const PROMETHEUS_ADAPTER: InfraAdapter = createConfigAdapter({
  id: "prometheus",
  title: "Prometheus",
  category: "observability",
  tools: ["prometheus"],
  matches: isPrometheusFile,
  rules: [
    {
      id: INFRA_RULE_IDS.prometheus.plainHttpScrape,
      match: /^\s*scheme\s*:\s*["']?http["']?\s*$/gm,
      message: "Prometheus scrapes a target over plain HTTP",
      evidence: ["set scheme: https and a trusted CA for the target"],
    },
    {
      id: INFRA_RULE_IDS.prometheus.literalSecret,
      match: /^\s*(?:password|bearer_token|credentials)\s*:\s*["']?[^"'\s$#]{6,}/gim,
      unless: /password_file\s*:/,
      message: "Prometheus stores a literal credential",
      evidence: ["use password_file/credentials_file instead of an inline value"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.prometheus.noAlerting,
      require: /(?:^\s*alerting\s*:|^\s*rule_files\s*:)/m,
      message: "Prometheus has no alerting rules configured",
      evidence: ["a scrape-only Prometheus monitors nothing; add rule_files or alerting"],
      severity: "info",
    },
  ],
  conformance: {
    defect: [
      {
        path: "prometheus.yml",
        source: [
          "scrape_configs:",
          "  - job_name: api",
          "    scheme: http",
          "    basic_auth:",
          "      password: supersecret",
          "",
        ].join("\n"),
      },
    ],
    clean: [
      {
        path: "prometheus.yml",
        source: [
          "scrape_configs:",
          "  - job_name: api",
          "    scheme: https",
          "    basic_auth:",
          "      password_file: /etc/prometheus/pw",
          "alerting:",
          "  alertmanagers:",
          "    - static_configs:",
          '        - targets: ["alertmanager:9093"]',
          "",
        ].join("\n"),
      },
    ],
  },
})

export const OTEL_ADAPTER: InfraAdapter = createConfigAdapter({
  id: "otel",
  title: "OpenTelemetry Collector",
  category: "observability",
  tools: ["otel"],
  matches: isOtelFile,
  rules: [
    {
      id: INFRA_RULE_IDS.otel.insecureExporter,
      match: /^\s*insecure\s*:\s*true/gim,
      message: "an OTLP exporter disables TLS verification",
      evidence: ["remove insecure: true and configure a CA"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.otel.missingReceiverTls,
      require: /^\s*tls\s*:/m,
      message: "the collector receivers accept plaintext traffic",
      evidence: ["add a tls block to every receiver"],
      applyTo: (file) => /^\s*receivers\s*:/m.test(file.source),
    },
    {
      id: INFRA_RULE_IDS.otel.literalSecret,
      match: /^\s*(?:api_key|token|authorization)\s*:\s*["'][^"'$]{8,}["']/gim,
      message: "the collector stores a literal credential",
      evidence: ["use ${env:VAR} expansion or a secret extension"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.otel.noPiiRedaction,
      require: /^\s*(?:attributes|transform)\/[A-Za-z0-9_-]+\s*:/m,
      message: "the collector pipeline has no PII-redaction processor",
      evidence: ["add an attributes/transform processor that removes user data"],
      severity: "info",
      applyTo: (file) => /^\s*processors\s*:/m.test(file.source) || /^\s*service\s*:/m.test(file.source),
    },
  ],
  conformance: {
    defect: [
      {
        path: "otel-collector.yaml",
        source: [
          "receivers:",
          "  otlp:",
          "    protocols:",
          "      grpc:",
          "exporters:",
          "  otlp:",
          "    endpoint: http://otel:4317",
          '    api_key: "abcdef123456"',
          "service:",
          "  pipelines:",
          "    traces:",
          "      receivers: [otlp]",
          "      exporters: [otlp]",
          "",
        ].join("\n"),
      },
      {
        path: "otel-insecure.yaml",
        source: [
          "receivers:",
          "  otlp:",
          "    protocols:",
          "      http:",
          "exporters:",
          "  otlp:",
          "    endpoint: otel:4317",
          "    tls:",
          "      insecure: true",
          "service:",
          "  pipelines:",
          "    metrics:",
          "      receivers: [otlp]",
          "      exporters: [otlp]",
          "",
        ].join("\n"),
      },
    ],
    clean: [
      {
        path: "otel-collector.yaml",
        source: [
          "receivers:",
          "  otlp:",
          "    protocols:",
          "      grpc:",
          "        tls:",
          "          cert_file: /etc/otel/cert.pem",
          "exporters:",
          "  otlp:",
          "    endpoint: otel:4317",
          "    tls:",
          "      insecure: false",
          "processors:",
          "  attributes/redact:",
          "    actions:",
          "      - key: user.email",
          "        action: delete",
          "service:",
          "  pipelines:",
          "    traces:",
          "      receivers: [otlp]",
          "      processors: [attributes/redact]",
          "      exporters: [otlp]",
          "",
        ].join("\n"),
      },
    ],
  },
})
