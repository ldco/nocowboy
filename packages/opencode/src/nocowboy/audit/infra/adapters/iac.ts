/**
 * Infrastructure-as-code adapters: Terraform and Ansible.
 *
 * These prove the IaC defects a config read can prove: a public resource, a
 * wildcard IAM statement, an unencrypted state backend or storage volume, a
 * literal secret, and an Ansible task that disables certificate verification.
 * Drift is not a static property of one file and stays with the semantic pass.
 */

import { createConfigAdapter } from "../config-adapter"
import { INFRA_RULE_IDS } from "../rules"
import type { InfraAdapter } from "../types"
import { isAnsibleFile, isTerraformPath } from "../detect"

export const TERRAFORM_ADAPTER: InfraAdapter = createConfigAdapter({
  id: "terraform",
  title: "Terraform",
  category: "iac",
  tools: ["terraform"],
  matches: (file) => isTerraformPath(file.path),
  rules: [
    {
      id: INFRA_RULE_IDS.terraform.publicResource,
      match: /^\s*(?:publicly_accessible|publicly_readable)\s*=\s*true|^\s*acl\s*=\s*["']public-read(?:-write)?["']/gim,
      message: "a Terraform resource is public",
      evidence: ["remove the public flag or restrict it to a private network"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.terraform.wildcardIam,
      match: /^\s*actions\s*=\s*\[[^\]]*["']\*["']/gm,
      message: "an IAM policy grants wildcard actions",
      evidence: ["list the actions the principal needs"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.terraform.unencryptedState,
      match: /^\s*backend\s+["']s3["']\s*\{/gm,
      unless: /encrypt\s*=\s*true/,
      message: "the S3 state backend does not enable encryption",
      evidence: ["set encrypt = true on the backend"],
    },
    {
      id: INFRA_RULE_IDS.terraform.unencryptedStorage,
      match: /^\s*resource\s+["']aws_(?:db_instance|rds_cluster|s3_bucket|efs_file_system)["']/gm,
      unless: /(?:storage_encrypted\s*=\s*true|server_side_encryption_configuration|kms_master_key_id)/,
      message: "a storage resource declares no at-rest encryption",
      evidence: ["enable storage_encrypted/server-side encryption or a KMS key"],
    },
    {
      id: INFRA_RULE_IDS.terraform.plaintextSecret,
      match: /^\s*(?:password|secret_key|api_key|access_key|token)\s*=\s*["'][^"'$]{8,}["']/gim,
      message: "Terraform stores a literal secret",
      evidence: ["use a variable, a secret manager data source, or sensitive = true"],
      severity: "error",
    },
  ],
  conformance: {
    defect: [
      {
        path: "main.tf",
        source: [
          "terraform {",
          '  backend "s3" {',
          '    bucket = "state"',
          "  }",
          "}",
          'resource "aws_db_instance" "db" {',
          "  publicly_accessible = true",
          '  password = "supersecret"',
          "}",
          'data "aws_iam_policy_document" "p" {',
          "  statement {",
          '    actions = ["*"]',
          "  }",
          "}",
          "",
        ].join("\n"),
      },
    ],
    clean: [
      {
        path: "main.tf",
        source: [
          "terraform {",
          '  backend "s3" {',
          '    bucket = "state"',
          "    encrypt = true",
          "  }",
          "}",
          'resource "aws_db_instance" "db" {',
          "  storage_encrypted = true",
          "}",
          'data "aws_iam_policy_document" "p" {',
          "  statement {",
          '    actions = ["s3:GetObject"]',
          "  }",
          "}",
          "",
        ].join("\n"),
      },
    ],
  },
})

export const ANSIBLE_ADAPTER: InfraAdapter = createConfigAdapter({
  id: "ansible",
  title: "Ansible",
  category: "iac",
  tools: ["ansible"],
  matches: isAnsibleFile,
  rules: [
    {
      id: INFRA_RULE_IDS.ansible.plaintextSecret,
      match: /^\s*(?:password|passwd|token|api_key|secret)\s*:\s*["']?(?!\{\{|\!vault)[^\s"']{6,}/gim,
      message: "an Ansible task stores a literal secret",
      evidence: ["use a vaulted variable or ansible-vault"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.ansible.tlsVerifyDisabled,
      match: /^\s*(?:validate_certs|ssl_verify|verify_ssl)\s*:\s*(?:false|no)\b/gim,
      message: "an Ansible task disables certificate verification",
      evidence: ["a disabled certificate check accepts any MITM certificate"],
      severity: "error",
    },
  ],
  conformance: {
    defect: [
      {
        path: "playbook.yml",
        source: [
          "- hosts: all",
          "  tasks:",
          "    - name: create user",
          "      postgresql_user:",
          '        password: "hunter2secret"',
          "    - name: fetch",
          "      get_url:",
          "        validate_certs: false",
          "",
        ].join("\n"),
      },
    ],
    clean: [
      {
        path: "playbook.yml",
        source: [
          "- hosts: all",
          "  tasks:",
          "    - name: create user",
          "      postgresql_user:",
          '        password: "{{ vault_db_password }}"',
          "    - name: fetch",
          "      get_url:",
          "        validate_certs: true",
          "",
        ].join("\n"),
      },
    ],
  },
})
