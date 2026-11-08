/**
 * Secret-manager adapters: Vault and SOPS.
 *
 * The deterministic share is the config that defeats the secret manager: a
 * Vault listener with TLS disabled or bound to every interface, a SOPS
 * creation rule with no recipient, and a file under `secrets/` that carries no
 * `sops:` metadata. Rotation and access review are manual attestations.
 */

import { createConfigAdapter } from "../config-adapter"
import { INFRA_RULE_IDS } from "../rules"
import { baseName, normalizePath } from "../../contract/domain/source"
import type { InfraAdapter } from "../types"
import { isSopsFile, isVaultFile } from "../detect"

export const VAULT_ADAPTER: InfraAdapter = createConfigAdapter({
  id: "vault",
  title: "HashiCorp Vault",
  category: "secrets",
  tools: ["vault"],
  matches: isVaultFile,
  rules: [
    {
      id: INFRA_RULE_IDS.vault.tlsDisabled,
      match: /^\s*tls_disable\s*=\s*true/gim,
      message: "the Vault listener has TLS disabled",
      evidence: ["set tls_disable = false and provide a certificate"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.vault.publicListener,
      match: /^\s*address\s*=\s*["']?0\.0\.0\.0:\d+/gm,
      unless: /tls_cert_file\s*=|tls_disable\s*=\s*false/,
      message: "the Vault listener is bound to every interface without TLS",
      evidence: ["bind to the private interface or terminate TLS in Vault"],
      severity: "error",
    },
  ],
  conformance: {
    defect: [
      {
        path: "vault.hcl",
        source: 'listener "tcp" {\n  address = "0.0.0.0:8200"\n  tls_disable = true\n}\n',
      },
    ],
    clean: [
      {
        path: "vault.hcl",
        source: [
          'listener "tcp" {',
          '  address = "127.0.0.1:8200"',
          "  tls_disable = false",
          '  tls_cert_file = "/etc/vault/cert.pem"',
          "}",
          "",
        ].join("\n"),
      },
    ],
  },
})

export const SOPS_ADAPTER: InfraAdapter = createConfigAdapter({
  id: "sops",
  title: "SOPS",
  category: "secrets",
  tools: ["sops"],
  matches: isSopsFile,
  rules: [
    {
      id: INFRA_RULE_IDS.sops.noRecipient,
      require: /(?:age|pgp|kms|gcp_kms|azure_kv|hc_vault)\s*:/m,
      message: "a SOPS creation rule has no recipient",
      evidence: ["add an age/pgp/kms recipient so the file can be decrypted"],
      applyTo: (file) => /^\.sops\.ya?ml$/.test(baseName(file.path)),
    },
    {
      id: INFRA_RULE_IDS.sops.plaintextSecret,
      match: /^\s*(?:password|passwd|token|api_key|secret_key)\s*:\s*["']?[^"'\s$#]{6,}/gim,
      unless: /^\s*sops\s*:/m,
      message: "a secrets file carries no SOPS metadata",
      evidence: ["encrypt the file with sops or remove it from the secrets directory"],
      severity: "error",
      applyTo: (file) => normalizePath(file.path).includes("secrets/"),
    },
  ],
  conformance: {
    defect: [
      {
        path: ".sops.yaml",
        source: "creation_rules:\n  - path_regex: secrets/.*\\.yaml$\n",
      },
      { path: "secrets/app.yaml", source: "password: hunter2secret\n" },
    ],
    clean: [
      {
        path: ".sops.yaml",
        source: "creation_rules:\n  - path_regex: secrets/.*\\.yaml$\n    age: age1example\n",
      },
      {
        path: "secrets/app.yaml",
        source: "password: ENC[AES256_GCM,data:abc,iv:def]\nsops:\n  mac: ENC[AES256_GCM,data:abc]\n",
      },
    ],
  },
})
