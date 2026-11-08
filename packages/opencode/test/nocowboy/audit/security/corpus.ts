/**
 * Security-domain corpus.
 *
 * One defect case and one clean case per automated category, plus the Python
 * cases that prove the reused language-pack detectors. A defect case lists the
 * exact rules it must trip; a clean case must produce no finding at all. The
 * corpus lives in a test module, outside the audited scope, so the audit cannot
 * read its own fixtures.
 */

import type { SecurityCategoryId } from "../../../../src/nocowboy/audit/rules/security/types"
import { REUSED_SECURITY_RULE_IDS, SECURITY_RULE_IDS } from "../../../../src/nocowboy/audit/rules/security/types"

export interface SecurityCorpusFile {
  path: string
  source: string
}

export interface SecurityCorpusCase {
  id: string
  category: SecurityCategoryId
  verdict: "defect" | "clean"
  files: readonly SecurityCorpusFile[]
  /** Rules a defect case must trip; absent for a clean case. */
  expectedRules?: readonly string[]
  note: string
}

const lines = (...items: string[]): string => items.join("\n")

export const SECURITY_CORPUS: readonly SecurityCorpusCase[] = [
  {
    id: "sec-auth-defect",
    category: "authentication",
    verdict: "defect",
    note: "MD5 password hash, plaintext compare, predictable reset token, fixed session, no lockout",
    expectedRules: [
      SECURITY_RULE_IDS.authWeakPasswordHash,
      SECURITY_RULE_IDS.authPlaintextPassword,
      SECURITY_RULE_IDS.authWeakResetToken,
      SECURITY_RULE_IDS.authSessionFixation,
      SECURITY_RULE_IDS.authMissingLockout,
    ],
    files: [
      {
        path: "src/auth.ts",
        source: lines(
          'import { createHash, randomBytes } from "node:crypto"',
          "export function login(req, users) {",
          "  const user = users.find((candidate) => candidate.email === req.body.email)",
          "  if (!user) return null",
          '  const hash = createHash("md5").update(req.body.password).digest("hex")',
          "  if (hash === user.passwordHash) {",
          "    req.session.user = { id: user.id }",
          "    return { token: randomBytes(8).toString(\"hex\") }",
          "  }",
          "  return null",
          "}",
          "export function legacyLogin(req, user) {",
          "  return req.body.password === user.password",
          "}",
          "export async function requestReset(req) {",
          '  const resetToken = Math.random().toString(36).slice(2)',
          "  await queueReset(req.body.email, resetToken)",
          "  return resetToken",
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-auth-clean",
    category: "authentication",
    verdict: "clean",
    note: "Argon2 compare, session regeneration and an attempt counter",
    files: [
      {
        path: "src/auth.ts",
        source: lines(
          'import { randomBytes } from "node:crypto"',
          'import { compare } from "argon2"',
          "const MAX_ATTEMPTS = 5",
          "export async function login(req, users, attempts) {",
          "  if ((attempts.get(req.ip) ?? 0) >= MAX_ATTEMPTS) return null",
          "  const user = users.find((candidate) => candidate.email === req.body.email)",
          "  if (!user) return null",
          "  const valid = await compare(req.body.password, user.passwordHash)",
          "  if (!valid) return null",
          "  await new Promise((resolve, reject) => req.session.regenerate((error) => (error ? reject(error) : resolve())))",
          "  req.session.user = { id: user.id }",
          '  return { token: randomBytes(32).toString("hex") }',
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-authz-defect",
    category: "authorization",
    verdict: "defect",
    note: "IDOR lookup, role from the client body, unprotected admin route",
    expectedRules: [
      SECURITY_RULE_IDS.authzIdor,
      SECURITY_RULE_IDS.authzPrivilegeFromClient,
      SECURITY_RULE_IDS.authzAdminRoute,
    ],
    files: [
      {
        path: "src/billing.ts",
        source: lines(
          "export async function getInvoice(req, db) {",
          "  const invoice = await db.invoice.findUnique({ where: { id: req.params.id } })",
          "  return invoice",
          "}",
          "export function decide(req) {",
          "  const role = req.body.role",
          '  return role === "admin"',
          "}",
          'app.get("/admin/users", (req, res) => res.json(listUsers()))',
        ),
      },
    ],
  },
  {
    id: "sec-authz-clean",
    category: "authorization",
    verdict: "clean",
    note: "Tenant-scoped lookup and an admin route behind a role guard",
    files: [
      {
        path: "src/billing.ts",
        source: lines(
          "export async function getInvoice(req, db) {",
          "  const invoice = await db.invoice.findUnique({ where: { id: req.params.id, tenantId: req.user.tenantId } })",
          "  if (!invoice) return null",
          "  return invoice",
          "}",
          'app.get("/admin/users", requireRole("admin"), (req, res) => res.json(listUsers()))',
        ),
      },
    ],
  },
  {
    id: "sec-session-defect",
    category: "session",
    verdict: "defect",
    note: "insecure cookie, missing CSRF, JWT none/decode/no-expiry, OAuth without state/PKCE, open redirect",
    expectedRules: [
      SECURITY_RULE_IDS.sessionCookieFlags,
      SECURITY_RULE_IDS.sessionCsrf,
      SECURITY_RULE_IDS.jwtAlgNone,
      SECURITY_RULE_IDS.jwtDecodeUnverified,
      SECURITY_RULE_IDS.jwtNoExpiry,
      SECURITY_RULE_IDS.oauthMissingState,
      SECURITY_RULE_IDS.oauthMissingPkce,
      SECURITY_RULE_IDS.oauthOpenRedirect,
    ],
    files: [
      {
        path: "src/session.ts",
        source: lines(
          'import jwt from "jsonwebtoken"',
          "export function createSession(req, res) {",
          '  res.cookie("session", req.body.token, {})',
          "  return res.redirect(req.query.next)",
          "}",
          'app.post("/transfer", (req, res) => res.json(transfer(req.body)))',
          "export function tokenFor(user, secret) {",
          "  return jwt.sign({ sub: user.id }, secret)",
          "}",
          "export function readToken(token) {",
          "  return jwt.decode(token)",
          "}",
          "export function authorizeUrl(clientId, redirectUri) {",
          '  return new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri }).toString()',
          "}",
          "export function verify(token, key) {",
          '  return jwt.verify(token, key, { algorithms: ["none"] })',
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-session-clean",
    category: "session",
    verdict: "clean",
    note: "hardened cookie, signed expiry, verified algorithms, OAuth state and PKCE",
    files: [
      {
        path: "src/session.ts",
        source: lines(
          'import jwt from "jsonwebtoken"',
          "export function createSession(req, res, token) {",
          '  res.cookie("session", token, { httpOnly: true, secure: true, sameSite: "strict" })',
          '  return res.redirect("/dashboard")',
          "}",
          "export function tokenFor(user, secret) {",
          '  return jwt.sign({ sub: user.id }, secret, { expiresIn: "15m", algorithm: "HS256" })',
          "}",
          "export function verify(token, key) {",
          '  return jwt.verify(token, key, { algorithms: ["HS256"], issuer: "app", audience: "web" })',
          "}",
          "export function authorizeUrl(clientId, redirectUri, state, challenge) {",
          "  return new URLSearchParams({",
          '    response_type: "code",',
          "    client_id: clientId,",
          "    redirect_uri: redirectUri,",
          "    state,",
          "    code_challenge: challenge,",
          '    code_challenge_method: "S256",',
          "  }).toString()",
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-input-defect",
    category: "input",
    verdict: "defect",
    note: "SQL/command/path/header/log injection, prototype pollution, NoSQL object injection",
    expectedRules: [
      SECURITY_RULE_IDS.sqlInjection,
      SECURITY_RULE_IDS.commandInjection,
      SECURITY_RULE_IDS.pathTraversal,
      SECURITY_RULE_IDS.prototypePollution,
      SECURITY_RULE_IDS.headerInjection,
      SECURITY_RULE_IDS.logInjection,
      SECURITY_RULE_IDS.nosqlInjection,
    ],
    files: [
      {
        path: "src/input.ts",
        source: lines(
          'import { exec } from "node:child_process"',
          'import fs from "node:fs"',
          'import { merge } from "lodash"',
          "export function find(db, req) {",
          '  return db.query("SELECT * FROM users WHERE id = " + req.params.id)',
          "}",
          "export function run(req) {",
          '  return exec("convert " + req.body.path)',
          "}",
          "export function read(req) {",
          '  return fs.readFile(req.params.file, "utf8")',
          "}",
          "export function update(target, req) {",
          "  return merge(target, req.body)",
          "}",
          "export function header(res, req) {",
          '  res.setHeader("X-Tenant", req.query.tenant)',
          "}",
          "export function log(req) {",
          '  console.log("user", req.body.name)',
          "}",
          "export function lookup(db, req) {",
          "  return db.users.findOne(req.body)",
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-input-clean",
    category: "input",
    verdict: "clean",
    note: "parameterized SQL, execFile argv, basename path, structured logging",
    files: [
      {
        path: "src/input.ts",
        source: lines(
          'import { execFile } from "node:child_process"',
          'import fs from "node:fs"',
          'import path from "node:path"',
          'const UPLOAD_ROOT = "/srv/uploads"',
          "export function find(db, id) {",
          '  return db.query("SELECT * FROM users WHERE id = $1", [id])',
          "}",
          "export function run(file) {",
          '  return execFile("convert", [file])',
          "}",
          "export function read(file) {",
          '  return fs.readFile(path.join(UPLOAD_ROOT, path.basename(file)), "utf8")',
          "}",
          "export function log(message) {",
          "  logger.info({ message })",
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-input-py-defect",
    category: "input",
    verdict: "defect",
    note: "reused Python detectors: pickle, yaml.load, shell=True, XXE",
    expectedRules: [
      REUSED_SECURITY_RULE_IDS.pyPickle,
      REUSED_SECURITY_RULE_IDS.pyYaml,
      REUSED_SECURITY_RULE_IDS.pyShellTrue,
      SECURITY_RULE_IDS.xxe,
    ],
    files: [
      {
        path: "service/input.py",
        source: lines(
          "import pickle",
          "import subprocess",
          "import yaml",
          "from lxml import etree",
          "",
          "def restore(blob):",
          "    return pickle.loads(blob)",
          "",
          "def parse(text):",
          "    return yaml.load(text)",
          "",
          "def ping(host):",
          '    return subprocess.run("ping " + host, shell=True, capture_output=True)',
          "",
          "def read_xml(path):",
          "    return etree.parse(path)",
        ),
      },
    ],
  },
  {
    id: "sec-input-py-clean",
    category: "input",
    verdict: "clean",
    note: "JSON instead of pickle, safe_load, argv subprocess, XML entities disabled",
    files: [
      {
        path: "service/input.py",
        source: lines(
          "import json",
          "import subprocess",
          "import yaml",
          "from lxml import etree",
          "",
          "def restore(blob):",
          "    return json.loads(blob)",
          "",
          "def parse(text):",
          "    return yaml.safe_load(text)",
          "",
          "def ping(host):",
          '    return subprocess.run(["ping", "-c", "1", host], shell=False, capture_output=True)',
          "",
          "def read_xml(path):",
          "    parser = etree.XMLParser(resolve_entities=False)",
          "    return etree.parse(path, parser)",
        ),
      },
    ],
  },
  {
    id: "sec-ssrf-defect",
    category: "ssrf",
    verdict: "defect",
    note: "client URL, automatic redirects, metadata endpoint",
    expectedRules: [
      SECURITY_RULE_IDS.ssrfUserUrl,
      SECURITY_RULE_IDS.ssrfMetadata,
      SECURITY_RULE_IDS.ssrfRedirectFollow,
    ],
    files: [
      {
        path: "src/proxy.ts",
        source: lines(
          "export async function proxy(req) {",
          '  return fetch(req.query.url, { redirect: "follow" })',
          "}",
          "export async function instanceMetadata() {",
          '  return fetch("http://169.254.169.254/latest/meta-data/")',
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-ssrf-clean",
    category: "ssrf",
    verdict: "clean",
    note: "origin allowlist and redirects disabled",
    files: [
      {
        path: "src/proxy.ts",
        source: lines(
          'const ALLOWED_ORIGINS = new Set(["https://api.example.com"])',
          "export async function proxy(req) {",
          "  const target = new URL(req.query.url)",
          '  if (!ALLOWED_ORIGINS.has(target.origin)) throw new Error("blocked")',
          '  return fetch(target, { redirect: "error" })',
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-crypto-defect",
    category: "crypto",
    verdict: "defect",
    note: "MD5/ECB, TLS verification off, Math.random token, password logged",
    expectedRules: [
      SECURITY_RULE_IDS.weakCrypto,
      SECURITY_RULE_IDS.legacySha1,
      SECURITY_RULE_IDS.tlsVerification,
      SECURITY_RULE_IDS.insecureRandom,
      SECURITY_RULE_IDS.secretInLog,
    ],
    files: [
      {
        path: "src/crypto.ts",
        source: lines(
          'import { createHash, createCipheriv } from "node:crypto"',
          "export function digest(value) {",
          '  return createHash("md5").update(value).digest("hex")',
          "}",
          "export function legacyDigest(value) {",
          '  return createHash("sha1").update(value).digest("hex")',
          "}",
          "export function encrypt(key, iv, value) {",
          '  const cipher = createCipheriv("aes-128-ecb", key, iv)',
          "  return cipher.update(value)",
          "}",
          "export function client() {",
          "  return new HttpClient({ rejectUnauthorized: false })",
          "}",
          "export function issueToken() {",
          '  const token = Math.random().toString(36).slice(2)',
          "  return token",
          "}",
          "export function audit(req) {",
          "  const password = req.body.password",
          '  logger.info("login", password)',
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-crypto-clean",
    category: "crypto",
    verdict: "clean",
    note: "SHA-256/GCM, verified TLS, CSPRNG token, structured log",
    files: [
      {
        path: "src/crypto.ts",
        source: lines(
          'import { createHash, createCipheriv, randomBytes } from "node:crypto"',
          "export function digest(value) {",
          '  return createHash("sha256").update(value).digest("hex")',
          "}",
          "export function encrypt(key, iv, value) {",
          '  const cipher = createCipheriv("aes-256-gcm", key, iv)',
          "  return cipher.update(value)",
          "}",
          "export function client() {",
          "  return new HttpClient({ rejectUnauthorized: true })",
          "}",
          "export function issueToken() {",
          '  return randomBytes(32).toString("hex")',
          "}",
          "export function audit(auditUser) {",
          '  logger.info("login", { userId: auditUser.id })',
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-api-defect",
    category: "api-abuse",
    verdict: "defect",
    note: "unbounded page size and a password column in the response",
    expectedRules: [SECURITY_RULE_IDS.unboundedPagination, SECURITY_RULE_IDS.exposesSecretField],
    files: [
      {
        path: "src/api.ts",
        source: lines(
          "export async function list(req, db) {",
          "  const limit = Number(req.query.limit)",
          "  return db.user.findMany({ take: limit })",
          "}",
          "export async function profile(req, db) {",
          "  return db.user.findUnique({ where: { id: req.user.id }, select: { id: true, email: true, password: true } })",
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-api-clean",
    category: "api-abuse",
    verdict: "clean",
    note: "clamped page size and no secret column",
    files: [
      {
        path: "src/api.ts",
        source: lines(
          "export async function list(req, db) {",
          "  const limit = Math.min(Number(req.query.limit) || 20, 100)",
          "  return db.user.findMany({ take: limit })",
          "}",
          "export async function profile(req, db) {",
          "  return db.user.findUnique({ where: { id: req.user.id }, select: { id: true, email: true } })",
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-logic-defect",
    category: "business-logic",
    verdict: "defect",
    note: "client price, unvalidated quantity, non-transactional balance update",
    expectedRules: [
      SECURITY_RULE_IDS.priceFromClient,
      SECURITY_RULE_IDS.negativeQuantity,
      SECURITY_RULE_IDS.toctou,
    ],
    files: [
      {
        path: "src/checkout.ts",
        source: lines(
          "export async function checkout(req, db) {",
          "  const price = req.body.price",
          "  const quantity = req.body.quantity",
          "  const total = price * quantity",
          "  return db.order.create({ data: { total, quantity } })",
          "}",
          "export async function withdraw(account, amount) {",
          "  if (account.balance >= amount) {",
          "    account.balance -= amount",
          "  }",
          "  return account",
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-logic-clean",
    category: "business-logic",
    verdict: "clean",
    note: "server price, integer/positive quantity, transaction",
    files: [
      {
        path: "src/checkout.ts",
        source: lines(
          "export async function checkout(req, db) {",
          "  const quantity = req.body.quantity",
          '  if (!Number.isInteger(quantity) || quantity <= 0) throw new Error("invalid quantity")',
          "  const product = await db.product.findUnique({ where: { id: req.body.productId } })",
          "  const total = product.price * quantity",
          "  return db.order.create({ data: { total, quantity } })",
          "}",
          "export async function withdraw(db, accountId, amount) {",
          "  return db.transaction(async (tx) => {",
          "    const account = await tx.account.findUnique({ where: { id: accountId } })",
          '    if (account.balance < amount) throw new Error("insufficient funds")',
          "    return tx.account.update({ where: { id: accountId }, data: { balance: { decrement: amount } } })",
          "  })",
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-files-defect",
    category: "files",
    verdict: "defect",
    note: "unrestricted upload, original filename as path, unbounded extraction",
    expectedRules: [
      SECURITY_RULE_IDS.uploadUnrestricted,
      SECURITY_RULE_IDS.uploadOriginalName,
      SECURITY_RULE_IDS.zipBomb,
    ],
    files: [
      {
        path: "src/upload.ts",
        source: lines(
          'import multer from "multer"',
          'import fs from "node:fs"',
          'import path from "node:path"',
          'const upload = multer({ dest: "/tmp" })',
          "export function save(file) {",
          '  const target = path.join("/tmp", file.originalname)',
          "  return fs.writeFileSync(target, file.buffer)",
          "}",
          "export async function unpack(file) {",
          "  return unzip(file)",
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-files-clean",
    category: "files",
    verdict: "clean",
    note: "type/size limits, basename, bounded extraction",
    files: [
      {
        path: "src/upload.ts",
        source: lines(
          'import multer from "multer"',
          'import fs from "node:fs"',
          'import path from "node:path"',
          'const upload = multer({ dest: "/tmp", limits: { fileSize: 5_000_000 }, fileFilter: allowImage })',
          "export function save(file) {",
          "  const name = path.basename(file.originalname)",
          '  if (!name.endsWith(".png")) throw new Error("unsupported")',
          '  return fs.writeFileSync(path.join("/tmp", name), file.buffer)',
          "}",
          "export async function unpack(file, limit) {",
          "  return unzip(file, { maxFiles: limit })",
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-cloud-defect",
    category: "cloud-infra",
    verdict: "defect",
    note: "wildcard IAM, public bucket, open SSH, root container, secret echoed in CI",
    expectedRules: [
      SECURITY_RULE_IDS.iamWildcard,
      SECURITY_RULE_IDS.ciSecretEcho,
      REUSED_SECURITY_RULE_IDS.devopsDockerRootUser,
      REUSED_SECURITY_RULE_IDS.devopsS3PublicBucket,
      REUSED_SECURITY_RULE_IDS.assetIacOpenIngress,
    ],
    files: [
      {
        path: "infra/iam.json",
        source: lines(
          "{",
          '  "Version": "2012-10-17",',
          '  "Statement": [{ "Effect": "Allow", "Action": "*", "Resource": "*" }]',
          "}",
        ),
      },
      { path: "infra/minio-bucket.yaml", source: lines('acl = "public-read"') },
      {
        path: "infra/security-group.tf",
        source: lines(
          'resource "aws_security_group" "ssh" {',
          "  ingress {",
          "    from_port = 22",
          '    cidr_blocks = ["0.0.0.0/0"]',
          "  }",
          "}",
        ),
      },
      {
        path: "Dockerfile",
        source: lines("FROM node:20", "WORKDIR /app", "COPY . .", 'CMD ["node", "server.js"]'),
      },
      {
        path: ".github/workflows/deploy.yml",
        source: lines(
          "name: deploy",
          "on: push",
          "jobs:",
          "  deploy:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          "      - run: echo ${{ secrets.DEPLOY_TOKEN }}",
        ),
      },
    ],
  },
  {
    id: "sec-cloud-clean",
    category: "cloud-infra",
    verdict: "clean",
    note: "scoped IAM, private bucket, private CIDR, non-root user, silent CI",
    files: [
      {
        path: "infra/iam.json",
        source: lines(
          "{",
          '  "Version": "2012-10-17",',
          '  "Statement": [{ "Effect": "Allow", "Action": "s3:GetObject", "Resource": "arn:aws:s3:::bucket/*" }]',
          "}",
        ),
      },
      { path: "infra/minio-bucket.yaml", source: lines('acl = "private"') },
      {
        path: "infra/security-group.tf",
        source: lines(
          'resource "aws_security_group" "https" {',
          "  ingress {",
          "    from_port = 443",
          '    cidr_blocks = ["10.0.0.0/8"]',
          "  }",
          "}",
        ),
      },
      {
        path: "Dockerfile",
        source: lines("FROM node:20", "WORKDIR /app", "COPY . .", "USER node", 'CMD ["node", "server.js"]'),
      },
      {
        path: ".github/workflows/deploy.yml",
        source: lines(
          "name: deploy",
          "on: push",
          "jobs:",
          "  deploy:",
          "    runs-on: ubuntu-latest",
          "    steps:",
          '      - run: echo "deploy"',
        ),
      },
    ],
  },
  {
    id: "sec-cloud-tf-public-defect",
    category: "cloud-infra",
    verdict: "defect",
    note: "Terraform public ACL is owned by the devops adapter; exactly one rule fires",
    expectedRules: [REUSED_SECURITY_RULE_IDS.devopsTerraformPublicResource],
    files: [
      {
        path: "infra/public.tf",
        source: lines('resource "aws_s3_bucket" "public" {', '  bucket = "assets"', '  acl    = "public-read"', "}"),
      },
    ],
  },
  {
    id: "sec-cloud-tf-public-clean",
    category: "cloud-infra",
    verdict: "clean",
    note: "Terraform private ACL",
    files: [
      {
        path: "infra/public.tf",
        source: lines('resource "aws_s3_bucket" "private" {', '  bucket = "assets"', '  acl    = "private"', "}"),
      },
    ],
  },
  {
    id: "sec-cloud-tf-wildcard-defect",
    category: "cloud-infra",
    verdict: "defect",
    note: "Terraform wildcard IAM is owned by the devops adapter; the own rule is narrowed to raw policy JSON/YAML",
    expectedRules: [REUSED_SECURITY_RULE_IDS.devopsTerraformWildcardIam],
    files: [
      {
        path: "infra/iam.tf",
        source: lines('resource "aws_iam_policy" "wide" {', '  actions = ["*"]', "}"),
      },
    ],
  },
  {
    id: "sec-cloud-tf-wildcard-clean",
    category: "cloud-infra",
    verdict: "clean",
    note: "Terraform IAM with a specific action",
    files: [
      {
        path: "infra/iam.tf",
        source: lines('resource "aws_iam_policy" "narrow" {', '  actions = ["s3:GetObject"]', "}"),
      },
    ],
  },
  {
    id: "sec-cloud-bucket-defect",
    category: "cloud-infra",
    verdict: "defect",
    note: "public bucket forms the devops grammars do not parse: YAML acl:, MinIO acl:, GCS allUsers, CloudFormation PublicRead",
    expectedRules: [SECURITY_RULE_IDS.publicBucket],
    files: [
      { path: "config/storage.yaml", source: lines("bucket: assets", "acl: public-read") },
      { path: "infra/minio-bucket.yaml", source: lines("bucket: assets", "acl: public-read") },
      {
        path: "config/gcs.yaml",
        source: lines("bindings:", "  - role: roles/storage.objectViewer", "    members:", "      - allUsers"),
      },
      { path: "infra/cloudformation.yaml", source: lines("Resources:", "  Assets:", "    AccessControl: PublicRead") },
    ],
  },
  {
    id: "sec-cloud-bucket-clean",
    category: "cloud-infra",
    verdict: "clean",
    note: "private YAML/MinIO ACL, scoped GCS binding, CloudFormation Private",
    files: [
      { path: "config/storage.yaml", source: lines("bucket: assets", "acl: private") },
      { path: "infra/minio-bucket.yaml", source: lines("bucket: assets", "acl: private") },
      {
        path: "config/gcs.yaml",
        source: lines("bindings:", "  - role: roles/storage.objectViewer", "    members:", "      - user:ops@example.com"),
      },
      { path: "infra/cloudformation.yaml", source: lines("Resources:", "  Assets:", "    AccessControl: Private") },
    ],
  },
  {
    id: "sec-cloud-tf-jsonencode-defect",
    category: "cloud-infra",
    verdict: "defect",
    note: "wildcard IAM inside Terraform jsonencode is owned by the own quoted-Action rule",
    expectedRules: [SECURITY_RULE_IDS.iamWildcard],
    files: [
      {
        path: "infra/policy.tf",
        source: lines(
          'resource "aws_iam_policy" "wide" {',
          "  policy = jsonencode({",
          '    Statement = [{ "Action": "*", "Resource": "*" }]',
          "  })",
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-cloud-tf-jsonencode-clean",
    category: "cloud-infra",
    verdict: "clean",
    note: "scoped action inside Terraform jsonencode",
    files: [
      {
        path: "infra/policy.tf",
        source: lines(
          'resource "aws_iam_policy" "narrow" {',
          "  policy = jsonencode({",
          '    Statement = [{ "Action": "s3:GetObject", "Resource": "arn:aws:s3:::assets/*" }]',
          "  })",
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-data-defect",
    category: "data-protection",
    verdict: "defect",
    note: "email and phone written to the log",
    expectedRules: [SECURITY_RULE_IDS.piiInLog],
    files: [
      {
        path: "src/audit.ts",
        source: lines(
          "export function audit(user) {",
          '  logger.info("user login", user.email, user.phone)',
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-data-clean",
    category: "data-protection",
    verdict: "clean",
    note: "only the numeric id is logged",
    files: [
      {
        path: "src/audit.ts",
        source: lines(
          "export function audit(user) {",
          '  logger.info("user login", { userId: user.id })',
          "}",
        ),
      },
    ],
  },
  {
    id: "sec-observability-defect",
    category: "observability",
    verdict: "defect",
    note: "stack trace in the response and a debug endpoint",
    expectedRules: [SECURITY_RULE_IDS.stackTrace, SECURITY_RULE_IDS.debugEndpoint],
    files: [
      {
        path: "src/server.ts",
        source: lines(
          "export function fail(res, error) {",
          "  return res.status(500).json({ error: error.stack })",
          "}",
          'app.get("/debug/config", (req, res) => res.json(config))',
        ),
      },
    ],
  },
  {
    id: "sec-observability-clean",
    category: "observability",
    verdict: "clean",
    note: "generic error response and a health endpoint",
    files: [
      {
        path: "src/server.ts",
        source: lines(
          "export function fail(res, error) {",
          '  logger.error("request failed", error)',
          '  return res.status(500).json({ error: "internal_error" })',
          "}",
          'app.get("/health", (req, res) => res.json({ status: "ok" }))',
        ),
      },
    ],
  },
  {
    id: "sec-config-defect",
    category: "config",
    verdict: "defect",
    note: "default credentials and debug mode",
    expectedRules: [SECURITY_RULE_IDS.defaultCredentials, SECURITY_RULE_IDS.debugMode],
    files: [
      {
        path: "config/settings.json",
        source: lines("{", '  "admin": "admin",', '  "password": "changeme",', '  "debug": true', "}"),
      },
    ],
  },
  {
    id: "sec-config-clean",
    category: "config",
    verdict: "clean",
    note: "credentials from the environment, debug off",
    files: [
      {
        path: "config/settings.json",
        source: lines("{", '  "adminUser": "env:ADMIN_USER",', '  "password": "env:ADMIN_PASSWORD",', '  "debug": false', "}"),
      },
    ],
  },
]

/** Clean case that proves each blocking own rule silent. */
export const SECURITY_BLOCKING_PROOF: Readonly<Record<string, string>> = {
  [SECURITY_RULE_IDS.authWeakPasswordHash]: "sec-auth-clean",
  [SECURITY_RULE_IDS.jwtAlgNone]: "sec-session-clean",
  [SECURITY_RULE_IDS.sqlInjection]: "sec-input-clean",
  [SECURITY_RULE_IDS.ssrfMetadata]: "sec-ssrf-clean",
  [SECURITY_RULE_IDS.weakCrypto]: "sec-crypto-clean",
  [SECURITY_RULE_IDS.tlsVerification]: "sec-crypto-clean",
  [SECURITY_RULE_IDS.iamWildcard]: "sec-cloud-clean",
  [SECURITY_RULE_IDS.publicBucket]: "sec-cloud-bucket-clean",
  [SECURITY_RULE_IDS.stackTrace]: "sec-observability-clean",
  [SECURITY_RULE_IDS.defaultCredentials]: "sec-config-clean",
  [SECURITY_RULE_IDS.debugMode]: "sec-config-clean",
  // Reused pack rules are already held at FP=0 by the shared precision policy;
  // these cases re-prove them inside the security domain.
  [REUSED_SECURITY_RULE_IDS.tsUnsafeHtml]: "sec-input-clean",
  [REUSED_SECURITY_RULE_IDS.tsDynamicEval]: "sec-input-clean",
  [REUSED_SECURITY_RULE_IDS.tsHardcodedSecret]: "sec-crypto-clean",
  [REUSED_SECURITY_RULE_IDS.pyPickle]: "sec-input-py-clean",
  [REUSED_SECURITY_RULE_IDS.pyYaml]: "sec-input-py-clean",
  [REUSED_SECURITY_RULE_IDS.pyDynamicEval]: "sec-input-py-clean",
  [REUSED_SECURITY_RULE_IDS.pyShellTrue]: "sec-input-py-clean",
}
