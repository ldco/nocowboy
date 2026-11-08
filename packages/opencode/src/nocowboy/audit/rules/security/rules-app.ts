/**
 * Web-security checks for application code: authentication, authorization,
 * session/tokens, input/output and SSRF.
 *
 * Each check is a deterministic structural match. A match proves the construct
 * exists, not that the deployment is exploitable, so context-dependent checks
 * (`IDOR`, missing CSRF, business logic) are `hypothesis`; an unambiguous
 * literal (`algorithms: ["none"]`, `rejectUnauthorized: false`) is `confirmed`.
 */

import {
  AUTH_MIDDLEWARE,
  TENANT_FILTER,
  callHits,
  codeHits,
  includes,
  isDynamicArgument,
  isSanitizedPath,
  LOG_CALL,
  textHits,
} from "./probe"
import { SECURITY_RULE_IDS, type SecurityRuleDefinition } from "./types"

const isJs = (file: { language: string }): boolean => file.language === "typescript"
const isPython = (file: { language: string }): boolean => file.language === "python"
const isCode = (file: { kind: string }): boolean => file.kind === "code"

export const APP_SECURITY_RULES: readonly SecurityRuleDefinition[] = [
  // ── Authentication ──────────────────────────────────────────────────────
  {
    id: SECURITY_RULE_IDS.authWeakPasswordHash,
    category: "authentication",
    asvs: ["6.2.1", "6.2.2"],
    cwe: [916],
    severity: "critical",
    confidence: "confirmed",
    scope: "weak password hashing (MD5/SHA1) in a password context",
    message: "password material is hashed with a fast, broken algorithm",
    blockingEligible: true,
    match: (file) => {
      if (!isCode(file) || !includes(file, /\bpassword\b/i)) return []
      return codeHits(file, /\b(?:createHash|createHmac)\s*\(\s*["'](?:md5|sha1)["']|\bhashlib\.(?:md5|sha1)\s*\(/gi).filter(
        (hit) => /\bpassword\b/i.test(hit.evidence),
      )
    },
  },
  {
    id: SECURITY_RULE_IDS.authPlaintextPassword,
    category: "authentication",
    asvs: ["6.2.1"],
    cwe: [256],
    severity: "error",
    confidence: "hypothesis",
    scope: "direct comparison or storage of a plaintext password",
    message: "password is compared or stored without a password-hashing function",
    match: (file) =>
      isCode(file)
        ? codeHits(file, /\bpassword\s*===?\s*[\w.]|\w+\.password\s*===?\s*(?:req|request|input|body)\b/gi)
        : [],
  },
  {
    id: SECURITY_RULE_IDS.authWeakResetToken,
    category: "authentication",
    asvs: ["6.5.1"],
    cwe: [330],
    severity: "error",
    confidence: "confirmed",
    scope: "password-reset/verification token from a non-cryptographic PRNG",
    message: "a reset or verification token is generated with a predictable PRNG",
    match: (file) => {
      if (!isCode(file)) return []
      return codeHits(
        file,
        /\b(?:const|let|var)\s+\w*(?:reset|otp|verif|recover|nonce)\w*\s*=\s*Math\.random\s*\(/gi,
      )
    },
  },
  {
    id: SECURITY_RULE_IDS.authSessionFixation,
    category: "authentication",
    asvs: ["7.2.1"],
    cwe: [384],
    severity: "error",
    confidence: "hypothesis",
    scope: "login handler binds the session user without regenerating the session id",
    message: "the session id is reused across a privilege change (session fixation)",
    match: (file) => {
      if (!isCode(file) || !includes(file, /\b(?:login|signin|sign_in|authenticate)\b/i)) return []
      if (includes(file, /\bregenerate\s*\(/)) return []
      return codeHits(file, /\.session\s*\.\s*(?:user|userId|auth|account)\s*=/g)
    },
  },
  {
    id: SECURITY_RULE_IDS.authMissingLockout,
    category: "authentication",
    asvs: ["6.3.1"],
    cwe: [307],
    severity: "warning",
    confidence: "hypothesis",
    scope: "login handler without a rate-limit/lockout decision",
    message: "the login path has no lockout or rate-limit control against credential stuffing",
    match: (file) => {
      if (!isCode(file)) return []
      if (!includes(file, /password|session|token|credential|authenticate/i)) return []
      const handler = codeHits(
        file,
        /\b(?:async\s+)?function\s+login\b|\.post\s*\(\s*["'][^"']*(?:login|signin|sign-in)[^"']*["']/gi,
      )
      if (handler.length === 0) return []
      if (includes(file, /\b(?:rateLimit|rate_limit|throttle|lockout|maxAttempts|attempts|MAX_ATTEMPTS)\b/i)) return []
      return handler
    },
  },

  // ── Authorization ───────────────────────────────────────────────────────
  {
    id: SECURITY_RULE_IDS.authzIdor,
    category: "authorization",
    asvs: ["8.2.1"],
    cwe: [639],
    severity: "error",
    confidence: "hypothesis",
    scope: "object lookup by a client-supplied id without an owner/tenant constraint",
    message: "an object is fetched by a client-controlled id with no ownership or tenant filter",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(
        file,
        /\b(?:findUnique|findFirst|findById|findByPk|getOne)\s*\(/g,
        (call) => {
          if (!/\b(?:req|request)\s*\.\s*(?:params|query|args|GET)\b/.test(call.argsText)) return undefined
          if (TENANT_FILTER.test(call.argsText)) return undefined
          return { detail: "lookup has no userId/tenantId/ownerId constraint" }
        },
      )
    },
  },
  {
    id: SECURITY_RULE_IDS.authzPrivilegeFromClient,
    category: "authorization",
    asvs: ["8.1.1"],
    cwe: [915],
    severity: "error",
    confidence: "confirmed",
    scope: "role/admin flag taken from a request body/query/params",
    message: "an authorization attribute (role/isAdmin) is taken from client input",
    match: (file) =>
      isCode(file)
        ? codeHits(
            file,
            /\b(?:const|let|var)\s+(?:isAdmin|is_admin|role|roles|isSuperuser|permissions)\s*=\s*(?:req|request)\s*\.\s*(?:body|query|params)\s*\./g,
          )
        : [],
  },
  {
    id: SECURITY_RULE_IDS.authzAdminRoute,
    category: "authorization",
    asvs: ["8.2.1"],
    cwe: [284],
    severity: "error",
    confidence: "hypothesis",
    scope: "admin route registered without an auth middleware in the same registration",
    message: "an administrative route has no authentication/authorization middleware",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(
        file,
        /\b(?:app|router|server)\.(?:get|post|put|patch|delete|all|use)\s*\(/g,
        (call) => {
          const first = call.args[0] ?? ""
          if (!/\badmin\b/i.test(first)) return undefined
          if (AUTH_MIDDLEWARE.test(call.argsText)) return undefined
          return { detail: "admin route registration names no auth middleware" }
        },
      )
    },
  },

  // ── Session and tokens ──────────────────────────────────────────────────
  {
    id: SECURITY_RULE_IDS.sessionCookieFlags,
    category: "session",
    asvs: ["7.1.1", "7.1.2"],
    cwe: [614, 1004],
    severity: "error",
    confidence: "hypothesis",
    scope: "session cookie without HttpOnly/Secure/SameSite",
    message: "a session cookie is set without HttpOnly, Secure and SameSite",
    match: (file) => {
      if (!isJs(file)) return []
      return callHits(file, /\b(?:res\.cookie|cookies\.set|setCookie)\s*\(/g, (call) => {
        const options = call.args.slice(2).join(",")
        const httpOnly = /httpOnly\s*:\s*true/i.test(options)
        const secure = /secure\s*:\s*true/i.test(options)
        const sameSite = /sameSite\s*:\s*["'](?:strict|lax)["']/i.test(options)
        if (httpOnly && secure && sameSite) return undefined
        const missing = [
          ...(httpOnly ? [] : ["HttpOnly"]),
          ...(secure ? [] : ["Secure"]),
          ...(sameSite ? [] : ["SameSite=Strict|Lax"]),
        ]
        return { detail: `cookie is missing ${missing.join(", ")}` }
      })
    },
  },
  {
    id: SECURITY_RULE_IDS.sessionCsrf,
    category: "session",
    asvs: ["7.1.3"],
    cwe: [352],
    severity: "error",
    confidence: "hypothesis",
    scope: "state-changing route in a cookie-authenticated app without CSRF protection",
    message: "a state-changing route has no CSRF token or SameSite protection",
    match: (file) => {
      if (!isCode(file)) return []
      if (!includes(file, /\.session\b|res\.cookie|cookies\.set/)) return []
      if (includes(file, /\bcsrf|csurf|csrfToken|SameSite\b/i)) return []
      return codeHits(file, /\b(?:app|router)\.(?:post|put|patch|delete)\s*\(/g)
    },
  },
  {
    id: SECURITY_RULE_IDS.jwtAlgNone,
    category: "session",
    asvs: ["9.1.1"],
    cwe: [347],
    severity: "critical",
    confidence: "confirmed",
    scope: "JWT verification/creation accepting the `none` algorithm",
    message: "JWT handling accepts the `none` algorithm, disabling signature verification",
    blockingEligible: true,
    match: (file) => {
      if (!isCode(file) || !includes(file, /\bjwt\b|jose|jsonwebtoken/i)) return []
      return codeHits(file, /\balgorithms?\s*:\s*\[?\s*["']none["']/gi)
    },
  },
  {
    id: SECURITY_RULE_IDS.jwtDecodeUnverified,
    category: "session",
    asvs: ["9.1.1"],
    cwe: [345],
    severity: "error",
    confidence: "hypothesis",
    scope: "authorization decision based on an unverified JWT decode",
    message: "a token is decoded without signature verification and used as trusted identity",
    match: (file) => {
      if (!isCode(file) || !includes(file, /\b(?:auth|verify|token|session|user)\b/i)) return []
      return codeHits(file, /\bjwt\.decode\s*\(/g)
    },
  },
  {
    id: SECURITY_RULE_IDS.jwtNoExpiry,
    category: "session",
    asvs: ["9.1.2"],
    cwe: [613],
    severity: "error",
    confidence: "hypothesis",
    scope: "signed token without an expiry",
    message: "a JWT is signed without an expiry, so it cannot age out",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(file, /\bjwt\.sign\s*\(/g, (call) => {
        if (/\b(?:expiresIn|exp)\s*:/.test(call.argsText)) return undefined
        return { detail: "jwt.sign call has no expiresIn/exp claim" }
      })
    },
  },
  {
    id: SECURITY_RULE_IDS.oauthMissingState,
    category: "session",
    asvs: ["10.2.1"],
    cwe: [352],
    severity: "error",
    confidence: "hypothesis",
    scope: "OAuth authorization request without a state parameter",
    message: "the OAuth authorization request carries no state parameter (login CSRF)",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(file, /\bnew\s+URLSearchParams\s*\(/g, (call) => {
        if (!/\bresponse_type\b/.test(call.argsText)) return undefined
        if (/\bstate\b/.test(call.argsText)) return undefined
        return { detail: "response_type=code without state" }
      })
    },
  },
  {
    id: SECURITY_RULE_IDS.oauthMissingPkce,
    category: "session",
    asvs: ["10.3.1"],
    cwe: [287],
    severity: "warning",
    confidence: "hypothesis",
    scope: "authorization-code flow without PKCE",
    message: "the authorization-code flow does not send a PKCE code_challenge",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(file, /\bnew\s+URLSearchParams\s*\(/g, (call) => {
        if (!/\bresponse_type\b/.test(call.argsText)) return undefined
        if (/\bcode_challenge\b/.test(call.argsText)) return undefined
        return { detail: "authorization-code flow without code_challenge" }
      })
    },
  },
  {
    id: SECURITY_RULE_IDS.oauthOpenRedirect,
    category: "session",
    asvs: ["10.4.1"],
    cwe: [601],
    severity: "error",
    confidence: "hypothesis",
    scope: "redirect target taken from request input without an allowlist",
    message: "the redirect target comes from client input with no allowlist check",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(file, /\b(?:res\.redirect|redirect|location\.assign|location\.replace)\s*\(/g, (call) => {
        if (!/\b(?:req|request)\b/.test(call.argsText)) return undefined
        if (/\b(?:allowlist|ALLOWED|safeRedirect|startsWith)\b/.test(call.argsText)) return undefined
        return { detail: "redirect target is client-controlled" }
      })
    },
  },

  // ── Input and output ────────────────────────────────────────────────────
  {
    id: SECURITY_RULE_IDS.sqlInjection,
    category: "input",
    asvs: ["1.2.1"],
    cwe: [89],
    severity: "critical",
    confidence: "confirmed",
    scope: "SQL statement built by concatenation/interpolation",
    message: "a SQL statement is built dynamically, so input can change its structure",
    blockingEligible: true,
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(file, /\b(?:\.query|\.execute|\.raw|\.executeRaw|\.queryRaw|query|execute)\s*\(/g, (call) => {
        const text = call.args[0] ?? ""
        if (!isDynamicArgument(text)) return undefined
        if (!/\b(?:SELECT|INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|PRAGMA|WITH|REPLACE)\b/i.test(text)) return undefined
        if (!/\b(?:req|request)\s*\.\s*(?:query|body|params|args|GET|POST)\b/.test(text)) return undefined
        return { detail: "query text is concatenated or interpolated with client input" }
      })
    },
  },
  {
    id: SECURITY_RULE_IDS.nosqlInjection,
    category: "input",
    asvs: ["1.2.2"],
    cwe: [943],
    severity: "error",
    confidence: "hypothesis",
    scope: "request object passed directly into a NoSQL query operator",
    message: "a raw request object reaches a NoSQL query, so query operators can be injected",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(file, /\b(?:findOne|findMany|updateOne|updateMany|deleteOne|deleteMany)\s*\(/g, (call) => {
        if (!/\b(?:req|request)\s*\.\s*(?:body|query|args)\b/.test(call.argsText)) return undefined
        return { detail: "request body reaches the query filter" }
      })
    },
  },
  {
    id: SECURITY_RULE_IDS.commandInjection,
    category: "input",
    asvs: ["1.2.1"],
    cwe: [78],
    severity: "critical",
    confidence: "confirmed",
    scope: "shell command built from dynamic input",
    message: "a shell command is built dynamically, so input can inject arguments",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(file, /\b(?:exec|execSync)\s*\(|\bos\.(?:system|popen)\s*\(/g, (call) => {
        const command = call.args[0] ?? ""
        if (!isDynamicArgument(command)) return undefined
        if (!/\b(?:req|request)\s*\.\s*(?:query|body|params|args|GET|POST|headers?)\b/.test(command)) return undefined
        return { detail: "command string is concatenated or interpolated with client input" }
      })
    },
  },
  {
    id: SECURITY_RULE_IDS.pathTraversal,
    category: "input",
    asvs: ["5.2.1"],
    cwe: [22],
    severity: "critical",
    confidence: "confirmed",
    scope: "filesystem path taken from request input without basename/normalize",
    message: "a request value reaches a filesystem path without sanitization",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(
        file,
        /\b(?:readFile|readFileSync|sendFile|createReadStream|open|writeFile|writeFileSync)\s*\(/g,
        (call) => {
          const target = call.args[0]
          if (!target || !/\b(?:req|request)\s*\.\s*(?:params|query|body|args|files?|GET|POST)\b/.test(target)) return undefined
          if (isSanitizedPath(target)) return undefined
          return { detail: "request value is used as a filesystem path" }
        },
      )
    },
  },
  {
    id: SECURITY_RULE_IDS.prototypePollution,
    category: "input",
    asvs: ["1.3.1"],
    cwe: [1321],
    severity: "error",
    confidence: "confirmed",
    scope: "deep merge of a request body into an object",
    message: "a request body is deep-merged, so `__proto__` can pollute the prototype",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(file, /\b(?:merge|mergeDeep|deepMerge|defaultsDeep|Object\.assign)\s*\(/g, (call) => {
        if (!/\b(?:req|request)\s*\.\s*(?:body|query|args)\b/.test(call.argsText)) return undefined
        return { detail: "request body reaches a deep merge" }
      })
    },
  },
  {
    id: SECURITY_RULE_IDS.headerInjection,
    category: "input",
    asvs: ["1.2.1"],
    cwe: [113],
    severity: "error",
    confidence: "hypothesis",
    scope: "response header value taken from request input",
    message: "a response header value comes from client input and can inject headers",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(file, /\b(?:setHeader|res\.set|\.header)\s*\(/g, (call) => {
        const value = call.args.slice(1).join(",")
        if (!/\b(?:req|request)\s*\./.test(value)) return undefined
        return { detail: "header value is client-controlled" }
      })
    },
  },
  {
    id: SECURITY_RULE_IDS.logInjection,
    category: "input",
    asvs: ["1.2.1"],
    cwe: [117],
    severity: "warning",
    confidence: "hypothesis",
    scope: "request input written directly to a log sink",
    message: "client input is logged verbatim, allowing log forging/injection",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(file, LOG_CALL, (call) => {
        if (!/\b(?:req|request)\s*\.\s*(?:query|body|params|args|GET|POST|headers?)\b/.test(call.argsText)) return undefined
        return { detail: "request value reaches a log sink unescaped" }
      })
    },
  },
  {
    id: SECURITY_RULE_IDS.xxe,
    category: "input",
    asvs: ["1.6.1"],
    cwe: [611],
    severity: "error",
    confidence: "hypothesis",
    scope: "XML parser left with external entities enabled",
    message: "an XML parser is used without disabling external entity resolution",
    match: (file) => {
      if (!isPython(file)) return []
      if (includes(file, /\bresolve_entities\s*=\s*False|forbid_dtd|defusedxml\b/)) return []
      return codeHits(file, /\b(?:etree|ElementTree|lxml)\s*\.\s*(?:parse|fromstring|XML)\s*\(/g)
    },
  },

  // ── SSRF and egress ─────────────────────────────────────────────────────
  {
    id: SECURITY_RULE_IDS.ssrfUserUrl,
    category: "ssrf",
    asvs: ["12.6.1"],
    cwe: [918],
    severity: "critical",
    confidence: "confirmed",
    scope: "outbound request to a client-supplied URL",
    message: "an outbound request target is taken directly from client input",
    match: (file) => {
      if (!isCode(file)) return []
      return callHits(
        file,
        /\b(?:fetch|axios\.(?:get|post|put|delete)|http\.get|https\.get|requests\.(?:get|post)|urlopen)\s*\(/g,
        (call) => {
          const target = call.args[0] ?? ""
          if (!/\b(?:req|request)\s*\.\s*(?:query|body|params|args|GET|POST)\b/.test(target)) return undefined
          return { detail: "request value is the outbound URL" }
        },
      )
    },
  },
  {
    id: SECURITY_RULE_IDS.ssrfMetadata,
    category: "ssrf",
    asvs: ["12.6.1"],
    cwe: [918],
    severity: "critical",
    confidence: "confirmed",
    scope: "request to a cloud metadata endpoint",
    message: "the code reaches a cloud instance metadata endpoint",
    blockingEligible: true,
    match: (file) =>
      // The endpoint is a literal inside a string; the comment-stripped probe
      // keeps string bodies visible on purpose.
      textHits(file, /\b169\.254\.169\.254\b|\bmetadata\.google\.internal\b/g),
  },
  {
    id: SECURITY_RULE_IDS.ssrfRedirectFollow,
    category: "ssrf",
    asvs: ["12.6.1"],
    cwe: [601],
    severity: "warning",
    confidence: "hypothesis",
    scope: "outbound client follows redirects with a dynamic target",
    message: "redirects are followed automatically, so an allowlisted host can pivot",
    match: (file) => {
      if (!isCode(file)) return []
      if (!includes(file, /\b(?:fetch|axios|http\.get|https\.get|requests\.)\b/i)) return []
      return codeHits(file, /\bredirect\s*:\s*["']follow["']|\bmaxRedirects\s*:\s*\d+/g)
    },
  },
]
