/**
 * Cloud/edge adapters: Cloudflare and S3/MinIO.
 *
 * The deterministic share is the exposure a config read can prove: a literal
 * Cloudflare token or plain-HTTP route, and a public S3/MinIO bucket or policy,
 * missing at-rest encryption, and a literal object-store credential. CDN
 * configs stay detected-but-unchecked until they gain an adapter.
 */

import { createConfigAdapter } from "../config-adapter"
import { INFRA_RULE_IDS } from "../rules"
import type { InfraAdapter } from "../types"
import { isCloudflareFile, isS3File } from "../detect"

export const CLOUDFLARE_ADAPTER: InfraAdapter = createConfigAdapter({
  id: "cloudflare",
  title: "Cloudflare",
  category: "cloud",
  tools: ["cloudflare"],
  matches: isCloudflareFile,
  rules: [
    {
      id: INFRA_RULE_IDS.cloudflare.plaintextSecret,
      match: /^\s*(?:api_token|api_key|secret|account_key)\s*=\s*["'][^"'$]{8,}["']/gim,
      message: "the Cloudflare config stores a literal API token",
      evidence: ["inject the token from the environment or a secret store"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.cloudflare.plainHttpRoute,
      match: /^\s*route\s*=\s*["']http:\/\//gm,
      message: "a Cloudflare route serves plain HTTP",
      evidence: ["route the hostname over https"],
    },
  ],
  conformance: {
    defect: [
      {
        path: "wrangler.toml",
        source: 'name = "edge-api"\nroute = "http://example.com/*"\napi_token = "abcdef123456"\n',
      },
    ],
    clean: [
      {
        path: "wrangler.toml",
        source: 'name = "edge-api"\nroute = "https://example.com/*"\n',
      },
    ],
  },
})

export const S3_ADAPTER: InfraAdapter = createConfigAdapter({
  id: "s3",
  title: "S3 / MinIO",
  category: "cloud",
  tools: ["s3"],
  matches: isS3File,
  rules: [
    {
      id: INFRA_RULE_IDS.s3.publicBucket,
      match: /^\s*acl\s*=\s*["']public-read(?:-write)?["']|mc\s+anonymous\s+set\s+public/gim,
      message: "an object-store bucket is public",
      evidence: ["remove the public ACL or set it to private"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.s3.publicPolicy,
      match: /["']Principal["']\s*:\s*["']\*["']/g,
      message: "an S3 bucket policy grants every principal access",
      evidence: ["scope Principal to an account/role and the exact action"],
      severity: "error",
      applyTo: (file) => /"s3:/.test(file.source),
    },
    {
      id: INFRA_RULE_IDS.s3.noEncryption,
      require: /(?:server_side_encryption|sse_algorithm|MINIO_KMS|encryption\s*=\s*["'](?:AES256|aws:kms))/m,
      message: "the object store has no at-rest encryption configured",
      evidence: ["enable SSE-KMS or SSE-S3 on the bucket"],
      severity: "info",
      applyTo: (file) => /MINIO_/.test(file.source),
    },
    {
      id: INFRA_RULE_IDS.s3.plaintextSecret,
      match: /^\s*(?:MINIO_ROOT_PASSWORD|AWS_SECRET_ACCESS_KEY|MINIO_SECRET_KEY|secret_key)\s*[:=]\s*["']?[^"'\s$#]{6,}/gim,
      message: "the object-store config stores a literal credential",
      evidence: ["inject the credential from the environment or a secret store"],
      severity: "error",
    },
  ],
  conformance: {
    defect: [
      {
        path: "docker-compose.yml",
        source: [
          "services:",
          "  minio:",
          "    image: minio/minio",
          "    environment:",
          "      MINIO_ROOT_PASSWORD: minioadmin123",
          "",
        ].join("\n"),
      },
      {
        path: "bucket-policy.json",
        source: [
          "{",
          '  "Version": "2012-10-17",',
          '  "Statement": [',
          '    { "Effect": "Allow", "Principal": "*", "Action": "s3:GetObject", "Resource": "arn:aws:s3:::assets/*" }',
          "  ]",
          "}",
          "",
        ].join("\n"),
      },
    ],
    clean: [
      {
        path: "docker-compose.yml",
        source: [
          "services:",
          "  minio:",
          "    image: minio/minio",
          "    environment:",
          "      MINIO_ROOT_PASSWORD: ${MINIO_ROOT_PASSWORD}",
          "      MINIO_KMS_MASTER_KEY: ${MINIO_KMS_MASTER_KEY}",
          "",
        ].join("\n"),
      },
      {
        path: "bucket-policy.json",
        source: [
          "{",
          '  "Version": "2012-10-17",',
          '  "Statement": [',
          '    { "Effect": "Allow", "Principal": { "AWS": "arn:aws:iam::123:root" }, "Action": "s3:GetObject" }',
          "  ]",
          "}",
          "",
        ].join("\n"),
      },
    ],
  },
})
