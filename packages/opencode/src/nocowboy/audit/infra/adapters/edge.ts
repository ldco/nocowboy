/**
 * Edge/proxy adapters: Caddy, Envoy and HAProxy.
 *
 * The nginx and Traefik adapters need block structure; these three configs are
 * line-oriented, so they share the table-driven `createConfigAdapter`. Each
 * rule still proves one edge defect: plain HTTP, an exposed admin/stats
 * endpoint, missing security headers or timeouts, a TLS listener without a
 * certificate, and an external upstream reached over plain HTTP.
 */

import { createConfigAdapter } from "../config-adapter"
import { INFRA_RULE_IDS } from "../rules"
import type { InfraAdapter } from "../types"
import { isCaddyFile, isEnvoyFile, isHaproxyFile } from "../detect"

export const CADDY_ADAPTER: InfraAdapter = createConfigAdapter({
  id: "caddy",
  title: "Caddy",
  category: "edge",
  tools: ["caddy"],
  matches: isCaddyFile,
  rules: [
    {
      id: INFRA_RULE_IDS.caddy.plainHttp,
      match: /^\s*http:\/\/[^\s{]+\s*\{/gm,
      message: "a Caddy site is served only over plain HTTP",
      evidence: ["a site keyed by http:// disables automatic HTTPS"],
    },
    {
      id: INFRA_RULE_IDS.caddy.exposedAdmin,
      match: /^\s*admin\s+(?:0\.0\.0\.0|\[::\]):\d+/gm,
      message: "the Caddy admin endpoint is bound to every interface",
      evidence: ["bind the admin endpoint to localhost"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.caddy.missingSecurityHeaders,
      require: /Strict-Transport-Security/,
      message: "the Caddy site sends no Strict-Transport-Security header",
      evidence: ["add a header block with HSTS and X-Content-Type-Options"],
      severity: "info",
    },
    {
      id: INFRA_RULE_IDS.caddy.proxyInsecure,
      match: /reverse_proxy\s+http:\/\/(?!localhost\b|127\.0\.0\.1\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gm,
      message: "an external upstream is reached over plain HTTP",
      evidence: ["use https:// for an external upstream"],
    },
    {
      id: INFRA_RULE_IDS.caddy.noRateLimit,
      require: /rate_limit\s*\{|rate_limit\b/m,
      message: "the Caddy site has no request rate limit",
      evidence: ["add a rate_limit block to the site or route"],
    },
    {
      id: INFRA_RULE_IDS.caddy.noTimeout,
      require: /timeouts\s*\{|(?:read|write|dial)_timeout\b/m,
      message: "Caddy has no read/write/dial timeout",
      evidence: ["set a global timeouts block or a transport timeout"],
      severity: "info",
    },
  ],
  conformance: {
    defect: [
      {
        path: "Caddyfile",
        source: "http://example.com {\n  reverse_proxy http://api.example.com\n}\nadmin 0.0.0.0:2019\n",
      },
    ],
    clean: [
      {
        path: "Caddyfile",
        source: [
          "{",
          "  servers {",
          "    timeouts {",
          "      read_body 30s",
          "    }",
          "  }",
          "}",
          "example.com {",
          "  header {",
          '    Strict-Transport-Security "max-age=31536000"',
          "    X-Content-Type-Options nosniff",
          "  }",
          "  rate_limit {",
          "    zone api {",
          "      key {remote_host}",
          "      events 100",
          "      window 1m",
          "    }",
          "  }",
          "  reverse_proxy https://api.example.com",
          "}",
          "admin localhost:2019",
          "",
        ].join("\n"),
      },
    ],
  },
})

export const ENVOY_ADAPTER: InfraAdapter = createConfigAdapter({
  id: "envoy",
  title: "Envoy",
  category: "edge",
  tools: ["envoy"],
  matches: isEnvoyFile,
  rules: [
    {
      id: INFRA_RULE_IDS.envoy.adminExposed,
      match: /admin:[\s\S]{0,300}?address:\s*["']?0\.0\.0\.0["']?/g,
      message: "the Envoy admin interface is bound to every interface",
      evidence: ["bind the admin address to 127.0.0.1"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.envoy.missingTls,
      require: /transport_socket\s*:/m,
      message: "no Envoy listener or cluster declares a transport socket (TLS)",
      evidence: ["add a tls transport_socket for downstream and upstream traffic"],
      applyTo: (file) => /\blisteners\s*:/m.test(file.source),
    },
    {
      id: INFRA_RULE_IDS.envoy.missingSecurityHeaders,
      require: /response_headers_to_add\s*:/m,
      message: "Envoy response headers are not configured",
      evidence: ["add HSTS and X-Content-Type-Options with response_headers_to_add"],
      severity: "info",
    },
    {
      id: INFRA_RULE_IDS.envoy.missingTimeout,
      require: /(?:connect_)?timeout:\s*["']?\d+/m,
      message: "Envoy has no upstream timeout",
      evidence: ["a route or cluster without a timeout hangs until the connection dies"],
      severity: "info",
    },
    {
      id: INFRA_RULE_IDS.envoy.noRateLimit,
      require: /rate_limits\s*:/m,
      message: "Envoy has no rate limit on the route",
      evidence: ["add rate_limits to the route with a local or global limiter"],
    },
  ],
  conformance: {
    defect: [
      {
        path: "envoy.yaml",
        source: [
          "admin:",
          "  address:",
          "    socket_address: { address: 0.0.0.0, port_value: 9901 }",
          "static_resources:",
          "  listeners:",
          "    - name: http",
          "      address:",
          "        socket_address: { address: 0.0.0.0, port_value: 8080 }",
          "  clusters:",
          "    - name: api",
          "",
        ].join("\n"),
      },
    ],
    clean: [
      {
        path: "envoy.yaml",
        source: [
          "admin:",
          "  address:",
          "    socket_address: { address: 127.0.0.1, port_value: 9901 }",
          "static_resources:",
          "  listeners:",
          "    - name: https",
          "      transport_socket:",
          "        name: envoy.transport_sockets.tls",
          "      filter_chains:",
          "        - filters:",
          "            - name: envoy.filters.network.http_connection_manager",
          "              typed_config:",
          "                route_config:",
          "                  virtual_hosts:",
          "                    - name: api",
          "                      routes:",
          "                        - match: { prefix: \"/\" }",
          "                          route:",
          "                            cluster: api",
          "                            rate_limits:",
          "                              - actions:",
          "                                  - remote_address: {}",
          "  clusters:",
          "    - name: api",
          "      connect_timeout: 1s",
          "      transport_socket:",
          "        name: envoy.transport_sockets.tls",
          "      response_headers_to_add:",
          '        - header: { key: "Strict-Transport-Security", value: "max-age=31536000" }',
          "",
        ].join("\n"),
      },
    ],
  },
})

export const HAPROXY_ADAPTER: InfraAdapter = createConfigAdapter({
  id: "haproxy",
  title: "HAProxy",
  category: "edge",
  tools: ["haproxy"],
  matches: isHaproxyFile,
  rules: [
    {
      id: INFRA_RULE_IDS.haproxy.missingTls,
      match: /^\s*bind\s+[^\n]*:443\b(?![^\n]*\bssl\b)/gm,
      message: "an HAProxy frontend binds :443 without TLS",
      evidence: ["add ssl and a crt to the bind line"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.haproxy.exposedStats,
      match: /^\s*stats\s+enable\s*$/gm,
      unless: /^\s*stats\s+auth\b/m,
      message: "the HAProxy stats endpoint is enabled without authentication",
      evidence: ["add stats auth or bind the stats socket to localhost"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.haproxy.missingTimeout,
      require: /^\s*timeout\s+(?:connect|client|server)\b/m,
      message: "HAProxy has no connect/client/server timeout",
      evidence: ["an unbounded proxy holds sockets until the peer disappears"],
      severity: "info",
    },
    {
      id: INFRA_RULE_IDS.haproxy.plaintextSecret,
      match: /^\s*(?:password|secret|token)\s+\S{8,}/gim,
      unless: /(?:env\(|\$\{)/,
      message: "HAProxy config stores a literal secret",
      evidence: ["keep the secret out of the config file"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.haproxy.missingSecurityHeaders,
      require: /^\s*http-response\s+set-header\s+(?:Strict-Transport-Security|X-Content-Type-Options)/m,
      message: "HAProxy sets no security response headers",
      evidence: ["add http-response set-header for HSTS and X-Content-Type-Options"],
      severity: "info",
    },
    {
      id: INFRA_RULE_IDS.haproxy.noRateLimit,
      require: /^\s*stick-table\s+type\s+ip/m,
      message: "HAProxy has no request rate limit",
      evidence: ["add a stick-table store http_req_rate and deny over the limit"],
    },
  ],
  conformance: {
    defect: [
      {
        path: "haproxy.cfg",
        source: [
          "global",
          "  maxconn 2000",
          "",
          "frontend https",
          "  bind *:443",
          "  default_backend app",
          "  stats enable",
          "  password hunter2secret",
          "",
          "backend app",
          "  server api 10.0.0.1:8080",
          "",
        ].join("\n"),
      },
    ],
    clean: [
      {
        path: "haproxy.cfg",
        source: [
          "global",
          "  maxconn 2000",
          "",
          "defaults",
          "  timeout connect 5s",
          "  timeout client 30s",
          "  timeout server 30s",
          "",
          "frontend https",
          "  bind *:443 ssl crt /etc/ssl/site.pem",
          "  default_backend app",
          "  stats enable",
          "  stats auth admin:strongpassword",
          '  http-response set-header Strict-Transport-Security "max-age=31536000"',
          "  http-response set-header X-Content-Type-Options nosniff",
          "",
          "backend app",
          "  stick-table type ip size 100k store http_req_rate(10s)",
          "  http-request track-sc0 src",
          "  http-request deny deny_status 429 if { sc_http_req_rate(0) gt 100 }",
          "  server api 10.0.0.1:8080",
          "",
        ].join("\n"),
      },
    ],
  },
})
