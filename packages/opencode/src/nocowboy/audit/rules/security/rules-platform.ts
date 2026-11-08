/**
 * Web-security checks for the platform side: cryptography, API abuse,
 * business logic, files, cloud/infrastructure, data protection, observability
 * and configuration.
 *
 * Cloud and CI checks are gated to configuration files so a code comment or a
 * TypeScript string cannot fire them. The checks that read a literal value use
 * the comment-stripped probe (string bodies visible); the checks that are pure
 * code constructs run through the executable-code mask.
 */

import { isTerraformPath } from "../../infra/detect"
import {
  LOG_CALL,
  lineText,
  callHits,
  codeHits,
  includes,
  isWorkflowPath,
  textHits,
} from "./probe"
import { SECURITY_RULE_IDS, type SecurityRuleDefinition } from "./types"

const isCode = (file: { kind: string }): boolean => file.kind === "code"
const isConfig = (file: { kind: string }): boolean => file.kind === "config"

const SECRET_ARGUMENT =
  /^(?:[\w$]+\.)*(?:password|passwd|secret|token|apiKey|api_key|apiToken|api_token|authorization|credential)$/i
const PII_ARGUMENT =
  /^(?:[\w$]+\.)*(?:email|phone|phoneNumber|phone_number|ssn|socialSecurityNumber|cardNumber|card_number|passport|dateOfBirth|dob|address)$/i

export const PLATFORM_SECURITY_RULES: readonly SecurityRuleDefinition[] = [
  // ── Cryptography and secrets ────────────────────────────────────────────
  {
    id: SECURITY_RULE_IDS.weakCrypto,
    category: "crypto",
    asvs: ["11.1.1", "11.1.2"],
    cwe: [327],
    severity: "error",
    confidence: "confirmed",
    detector: "deterministic",
    scope: "broken hash/cipher algorithm (MD5/DES/RC4/ECB)",
    message: "a broken or weak cryptographic algorithm is used",
    blockingEligible: true,
    match: (file) => {
      if (!isCode(file)) return []
      // Password hashing has its own rule; do not double-report one defect.
      return codeHits(
        file,
        /\b(?:createHash|createHmac)\s*\(\s*["']md5["']|\bcreateCipheriv?\s*\(\s*["'](?:des|des-ede|rc2|rc4|aes-128-ecb|aes-192-ecb)["']|\bhashlib\.md5\s*\(|\bDES\.new\s*\(/gi,
      ).filter((hit) => !/\bpassword\b/i.test(hit.evidence))
    },
  },
  {
    id: SECURITY_RULE_IDS.legacySha1,
    category: "crypto",
    asvs: ["11.1.1"],
    cwe: [328],
    severity: "warning",
    confidence: "hypothesis",
    detector: "deterministic",
    scope: "SHA1 used as a general hash (content addressing, cache keys, signatures)",
    message: "SHA1 is collision-broken; a security use needs a stronger digest",
    match: (file) =>
      isCode(file)
        ? codeHits(
            file,
            /\b(?:createHash|createHmac)\s*\(\s*["']sha1["']|\bhashlib\.sha1\s*\(/gi,
          ).filter((hit) => !/\bpassword\b/i.test(hit.evidence))
        : [],
  },
  {
    id: SECURITY_RULE_IDS.tlsVerification,
    category: "crypto",
    asvs: ["12.1.1"],
    cwe: [295],
    severity: "critical",
    confidence: "confirmed",
    detector: "deterministic",
    scope: "TLS certificate verification disabled",
    message: "TLS certificate validation is disabled",
    blockingEligible: true,
    match: (file) =>
      isCode(file)
        ? codeHits(
            file,
            /\brejectUnauthorized\s*:\s*false|\bverify(?:_ssl)?\s*[:=]\s*(?:false|False)\b|\bNODE_TLS_REJECT_UNAUTHORIZED\s*=\s*["']?0\b/g,
          ).filter(
            (hit) => !/insecureTLS|insecure_tls|INSECURE_TLS|allowInsecure|allow_insecure/i.test(lineText(file, hit.line)),
          )
        : [],
  },
  {
    id: SECURITY_RULE_IDS.insecureRandom,
    category: "crypto",
    asvs: ["11.5.1"],
    cwe: [338],
    severity: "error",
    confidence: "confirmed",
    detector: "deterministic",
    scope: "token/nonce/session id generated with Math.random",
    message: "a security token is generated with a non-cryptographic PRNG",
    match: (file) => {
      if (!isCode(file)) return []
      return codeHits(file, /\b(?:const|let|var)\s+(?:token|secret|nonce|otp|sessionId|session_id)\s*=\s*Math\.random\s*\(/g)
    },
  },
  {
    id: SECURITY_RULE_IDS.secretInLog,
    category: "crypto",
    asvs: ["16.2.1"],
    cwe: [532],
    severity: "error",
    confidence: "hypothesis",
    detector: "deterministic",
    scope: "secret/token/password written to a log sink",
    message: "a credential value is written to a log",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(file, LOG_CALL, (call) => {
        if (!call.args.some((argument) => SECRET_ARGUMENT.test(argument.trim()))) return undefined
        return { detail: "a credential argument reaches a log sink" }
      })
    },
  },

  // ── API abuse ───────────────────────────────────────────────────────────
  {
    id: SECURITY_RULE_IDS.unboundedPagination,
    category: "api-abuse",
    asvs: ["4.2.1"],
    cwe: [770],
    severity: "warning",
    confidence: "hypothesis",
    detector: "deterministic",
    scope: "page size taken from the client without an upper bound",
    message: "the page size comes from the client with no upper bound",
    match: (file) => {
      if (!isCode(file)) return []
      if (includes(file, /\b(?:Math\.min|Math\.max|clamp|MAX_PAGE_SIZE|maxLimit|max_limit)\b/)) return []
      return codeHits(
        file,
        /\b(?:const|let|var)\s+(?:limit|pageSize|per_page|take)\s*=\s*(?:Number\s*\(\s*)?(?:req|request)\s*\.\s*(?:query|body|args|GET)\b|\b(?:take|limit|pageSize|per_page)\s*:\s*(?:Number\s*\(\s*)?(?:req|request)\s*\.\s*(?:query|body|args|GET)\b/g,
      )
    },
  },
  {
    id: SECURITY_RULE_IDS.exposesSecretField,
    category: "api-abuse",
    asvs: ["4.1.2"],
    cwe: [213],
    severity: "error",
    confidence: "confirmed",
    detector: "deterministic",
    scope: "response/query selecting a password or secret column",
    message: "a secret column is selected into a response payload",
    match: (file) =>
      isCode(file) ? codeHits(file, /\bpassword\s*:\s*true\b|\battributes\s*:\s*\[[^\]]*["']password["']/g) : [],
  },

  // ── Business logic ──────────────────────────────────────────────────────
  {
    id: SECURITY_RULE_IDS.priceFromClient,
    category: "business-logic",
    asvs: ["2.1.1"],
    cwe: [472],
    severity: "critical",
    confidence: "hypothesis",
    detector: "deterministic",
    scope: "price/amount/total accepted from client input",
    message: "a monetary value is taken from client input instead of the catalog",
    match: (file) =>
      isCode(file)
        ? codeHits(
            file,
            /\b(?:const|let|var)\s+(?:price|unitPrice|unit_price|amount|total|subtotal)\s*=\s*(?:req|request)\s*\.\s*(?:body|query|params|args)\s*\./g,
          )
        : [],
  },
  {
    id: SECURITY_RULE_IDS.negativeQuantity,
    category: "business-logic",
    asvs: ["2.2.1"],
    cwe: [1284],
    severity: "error",
    confidence: "hypothesis",
    detector: "deterministic",
    scope: "quantity/amount from client input without a positivity check",
    message: "a quantity from client input has no positivity/integer validation",
    match: (file) => {
      if (!isCode(file)) return []
      if (includes(file, /\b(?:quantity|qty|units)\s*(?:<=?|>=?|===?)\s*0|Number\.isInteger\s*\(/)) return []
      return codeHits(
        file,
        /\b(?:const|let|var)\s+(?:quantity|qty|units|amount)\s*=\s*(?:req|request)\s*\.\s*(?:body|query|params|args)\s*\./g,
      )
    },
  },
  {
    id: SECURITY_RULE_IDS.toctou,
    category: "business-logic",
    asvs: ["2.2.2"],
    cwe: [367],
    severity: "error",
    confidence: "hypothesis",
    detector: "deterministic",
    scope: "balance check followed by a non-transactional balance update",
    message: "a balance is checked then updated outside a transaction/lock (TOCTOU)",
    match: (file) => {
      if (!isCode(file)) return []
      if (includes(file, /\btransaction\b|\block\b|FOR UPDATE/i)) return []
      return codeHits(file, /\bif\s*\(\s*[\w.]*balance\s*(?:>=?|>)\s*[\w.]*amount/g)
    },
  },

  // ── Files and media ─────────────────────────────────────────────────────
  {
    id: SECURITY_RULE_IDS.uploadUnrestricted,
    category: "files",
    asvs: ["5.1.1"],
    cwe: [434],
    severity: "error",
    confidence: "hypothesis",
    detector: "deterministic",
    scope: "multipart upload without type/size limits",
    message: "an upload handler has no file-type or size limit",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(file, /\bmulter\s*\(/g, (call) => {
        if (/\b(?:fileFilter|limits)\b/.test(call.argsText)) return undefined
        return { detail: "multer is configured without fileFilter/limits" }
      })
    },
  },
  {
    id: SECURITY_RULE_IDS.zipBomb,
    category: "files",
    asvs: ["5.3.1"],
    cwe: [409],
    severity: "warning",
    confidence: "hypothesis",
    detector: "deterministic",
    scope: "archive extraction without a size/entry limit",
    message: "an archive is extracted with no size or entry-count limit",
    match: (file) => {
      if (!isCode(file)) return []
      if (includes(file, /\b(?:maxFiles|maxSize|max_entries|maxEntries|limit)\b/)) return []
      return callHits(file, /\b(?:unzip|extractall|tar\.extract)\s*\(/g, (call) => {
        if (/\b(?:maxFiles|maxSize|max_entries|maxEntries|limit)\b/.test(call.argsText)) return undefined
        return { detail: "extraction has no bounded input" }
      })
    },
  },
  {
    id: SECURITY_RULE_IDS.uploadOriginalName,
    category: "files",
    asvs: ["5.2.1"],
    cwe: [22],
    severity: "error",
    confidence: "hypothesis",
    detector: "deterministic",
    scope: "uploaded original filename used as a filesystem path",
    message: "the client-supplied filename reaches a filesystem path unsanitized",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(file, /\b(?:path\.join|path\.resolve|writeFile|writeFileSync|createWriteStream)\s*\(/g, (call) => {
        if (!/\b(?:originalname|original_name|filename)\b/.test(call.argsText)) return undefined
        if (/\bbasename\s*\(/.test(call.argsText)) return undefined
        return { detail: "client filename is joined into a path" }
      })
    },
  },

  // ── Cloud and infrastructure ────────────────────────────────────────────
  {
    id: SECURITY_RULE_IDS.iamWildcard,
    category: "cloud-infra",
    asvs: ["13.1.1"],
    cwe: [732],
    severity: "critical",
    confidence: "confirmed",
    detector: "deterministic",
    scope: "IAM policy statement granting a wildcard action/resource",
    message: "an IAM policy grants a wildcard action or resource",
    blockingEligible: true,
    // Quoted JSON `Action`/`Resource` (including `jsonencode` inside .tf) is
    // owned here; Terraform HCL `actions = ["*"]` is owned by
    // devops/terraform/wildcard-iam. The grammars cannot overlap.
    surface: isConfig,
    match: (file) =>
      isConfig(file)
        ? textHits(
            file,
            /(?:["']?Action["']?\s*:\s*["']\*["']|["']?Resource["']?\s*:\s*["']\*["']|["']?Action["']?\s*:\s*\*)/g,
          )
        : [],
  },
  {
    id: SECURITY_RULE_IDS.publicBucket,
    category: "cloud-infra",
    asvs: ["13.1.2"],
    cwe: [732],
    severity: "critical",
    confidence: "confirmed",
    detector: "deterministic",
    scope: "public bucket declared in a grammar the devops adapters do not parse: YAML acl:, GCS allUsers, CloudFormation AccessControl: PublicRead",
    message: "a bucket is declared public through a YAML/CloudFormation/GCS declaration",
    blockingEligible: true,
    surface: (file) => isConfig(file) && !isTerraformPath(file.path),
    match: (file) =>
      isConfig(file) && !isTerraformPath(file.path)
        ? textHits(
            file,
            /\bacl\s*:\s*["']?(?:public-read|public-read-write|public)\b|\ballUsers\b|\bAccessControl\s*:\s*["']?PublicRead["']?/gi,
          )
        : [],
  },
  {
    id: SECURITY_RULE_IDS.ciSecretEcho,
    category: "cloud-infra",
    asvs: ["16.2.1"],
    cwe: [532],
    severity: "critical",
    confidence: "confirmed",
    detector: "deterministic",
    scope: "CI job echoing a secret",
    message: "a CI step echoes a secret value into the build log",
    surface: (file) => isWorkflowPath(file.path),
    match: (file) =>
      isWorkflowPath(file.path)
        ? textHits(file, /echo\s+[^\n]*(?:\$\{\{\s*secrets\.|\$[A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|KEY)\b)/g)
        : [],
  },

  // ── Data protection ─────────────────────────────────────────────────────
  {
    id: SECURITY_RULE_IDS.piiInLog,
    category: "data-protection",
    asvs: ["14.2.1"],
    cwe: [532],
    severity: "error",
    confidence: "hypothesis",
    detector: "deterministic",
    scope: "PII value written to a log sink",
    message: "personal data is written to a log",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(file, LOG_CALL, (call) => {
        if (!call.args.some((argument) => PII_ARGUMENT.test(argument.trim()))) return undefined
        return { detail: "a PII argument reaches a log sink" }
      })
    },
  },

  // ── Observability and incident ──────────────────────────────────────────
  {
    id: SECURITY_RULE_IDS.stackTrace,
    category: "observability",
    asvs: ["16.3.1"],
    cwe: [209],
    severity: "error",
    confidence: "confirmed",
    detector: "deterministic",
    scope: "stack trace returned in a response",
    message: "an internal stack trace is returned to the client",
    blockingEligible: true,
    match: (file) =>
      isCode(file)
        ? codeHits(
            file,
            /\b(?:res|reply|response)\s*\.\s*(?:status\s*\([^)]*\)\s*\.\s*)?(?:json|send)\s*\([^)]*\.stack\b|\breturn\s+traceback\.format_exc\s*\(/g,
          )
        : [],
  },
  {
    id: SECURITY_RULE_IDS.debugEndpoint,
    category: "observability",
    asvs: ["13.3.1"],
    cwe: [489],
    severity: "error",
    confidence: "confirmed",
    detector: "deterministic",
    scope: "debug/actuator/swagger endpoint registered in the application",
    message: "a diagnostic endpoint is exposed by the application",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(file, /\b(?:app|router|server)\.(?:get|post|use|all)\s*\(/g, (call) => {
        if (!/(?:\/debug|\/__debug|\/actuator|\/swagger|\/graphiql|\/console)/i.test(call.args[0] ?? "")) return undefined
        return { detail: "diagnostic route is registered" }
      })
    },
  },

  // ── Configuration ───────────────────────────────────────────────────────
  {
    id: SECURITY_RULE_IDS.defaultCredentials,
    category: "config",
    asvs: ["13.2.1"],
    cwe: [1392],
    severity: "critical",
    confidence: "confirmed",
    detector: "deterministic",
    scope: "known default credential committed to the repository",
    message: "a well-known default credential is committed",
    blockingEligible: true,
    surface: isConfig,
    match: (file) =>
      isConfig(file)
        ? textHits(
            file,
            /["']?\b(?:password|passwd|pwd|admin|root|user)["']?\s*[:=]\s*["'](?:admin|root|password|passwd|123456|changeme|letmein|secret)["']/gi,
          )
        : [],
  },
  {
    id: SECURITY_RULE_IDS.debugMode,
    category: "config",
    asvs: ["13.3.2"],
    cwe: [489],
    severity: "error",
    confidence: "confirmed",
    detector: "deterministic",
    scope: "debug mode enabled in a configuration value",
    message: "debug mode is enabled in configuration",
    blockingEligible: true,
    surface: isConfig,
    match: (file) =>
      isConfig(file)
        ? textHits(
            file,
            /["']?\bDEBUG["']?\s*[:=]\s*(?:True|true|1)\b|["']?\bdebug["']?\s*[:=]\s*(?:True|true)\b|\bNODE_ENV\s*[:=]\s*["']?development\b/g,
          )
        : [],
  },
]
