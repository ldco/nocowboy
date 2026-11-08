/**
 * Data-store adapters: PostgreSQL, MySQL/MariaDB and Redis.
 *
 * A data store is the highest-value exposure in a Compose stack. These checks
 * prove the settings a config file can prove: trust authentication, TLS off,
 * a public bind address, weak password hashing, an empty root password, no
 * Redis auth, protected mode off, and no persistence. Backup/restore and
 * retention stay manual (topology + attestation).
 */

import { createConfigAdapter } from "../config-adapter"
import { INFRA_RULE_IDS } from "../rules"
import { baseName } from "../../contract/domain/source"
import type { InfraAdapter } from "../types"
import { isMysqlFile, isPostgresFile, isRedisFile } from "../detect"

const isPostgresqlConf = (path: string): boolean => baseName(path) === "postgresql.conf"
const isMyCnf = (path: string): boolean => baseName(path) === "my.cnf"
const isRedisConf = (path: string): boolean => baseName(path) === "redis.conf"

export const POSTGRES_ADAPTER: InfraAdapter = createConfigAdapter({
  id: "postgres",
  title: "PostgreSQL",
  category: "datastore",
  tools: ["postgres"],
  matches: isPostgresFile,
  rules: [
    {
      id: INFRA_RULE_IDS.postgres.trustAuth,
      match: /^\s*(?:host|local)\s+\S+\s+\S+\s+\S+\s+trust\b/gm,
      message: "pg_hba.conf accepts a connection without a password",
      evidence: ["replace trust with scram-sha-256"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.postgres.sslDisabled,
      match: /^\s*ssl\s*=\s*off\b/gim,
      message: "PostgreSQL has TLS explicitly disabled",
      evidence: ["set ssl = on and provide a certificate"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.postgres.publicBind,
      match: /^\s*listen_addresses\s*=\s*['"]?\*/gm,
      message: "PostgreSQL listens on every interface",
      evidence: ["bind to localhost or the private network interface"],
    },
    {
      id: INFRA_RULE_IDS.postgres.weakPasswordEncryption,
      match: /^\s*password_encryption\s*=\s*['"]?md5['"]?/gim,
      message: "PostgreSQL uses MD5 password hashing",
      evidence: ["set password_encryption = 'scram-sha-256'"],
    },
    {
      id: INFRA_RULE_IDS.postgres.missingSsl,
      require: /^\s*ssl\s*=\s*on\b/m,
      message: "postgresql.conf does not enable TLS",
      evidence: ["set ssl = on with ssl_cert_file and ssl_key_file"],
      applyTo: (file) => isPostgresqlConf(file.path),
    },
  ],
  conformance: {
    defect: [
      { path: "postgresql.conf", source: "listen_addresses = '*'\nssl = off\npassword_encryption = 'md5'\n" },
      { path: "pg_hba.conf", source: "host all all 0.0.0.0/0 trust\n" },
    ],
    clean: [
      {
        path: "postgresql.conf",
        source: "listen_addresses = 'localhost'\nssl = on\npassword_encryption = 'scram-sha-256'\n",
      },
      { path: "pg_hba.conf", source: "host all all 127.0.0.1/32 scram-sha-256\n" },
    ],
  },
})

export const MYSQL_ADAPTER: InfraAdapter = createConfigAdapter({
  id: "mysql",
  title: "MySQL / MariaDB",
  category: "datastore",
  tools: ["mysql"],
  matches: isMysqlFile,
  rules: [
    {
      id: INFRA_RULE_IDS.mysql.noTls,
      require: /^\s*require_secure_transport\s*=\s*(?:ON|1|true)\b/im,
      message: "my.cnf does not require secure transport",
      evidence: ["set require_secure_transport = ON"],
      applyTo: (file) => isMyCnf(file.path),
    },
    {
      id: INFRA_RULE_IDS.mysql.publicBind,
      match: /^\s*bind-address\s*=\s*['"]?0\.0\.0\.0/gm,
      message: "MySQL listens on every interface",
      evidence: ["bind to localhost or the private network interface"],
    },
    {
      id: INFRA_RULE_IDS.mysql.allowEmptyPassword,
      match: /MYSQL_ALLOW_EMPTY_PASSWORD\s*[:=]\s*["']?(?:yes|true|1)/gi,
      message: "the MySQL container allows an empty root password",
      evidence: ["set MYSQL_ROOT_PASSWORD from a secret store"],
      severity: "error",
    },
  ],
  conformance: {
    defect: [
      { path: "my.cnf", source: "[mysqld]\nbind-address = 0.0.0.0\n" },
      {
        path: "docker-compose.yml",
        source: [
          "services:",
          "  db:",
          "    image: mysql:8.0",
          "    environment:",
          '      MYSQL_ALLOW_EMPTY_PASSWORD: "yes"',
          "",
        ].join("\n"),
      },
    ],
    clean: [
      { path: "my.cnf", source: "[mysqld]\nbind-address = 127.0.0.1\nrequire_secure_transport = ON\n" },
      {
        path: "docker-compose.yml",
        source: [
          "services:",
          "  db:",
          "    image: mysql:8.0",
          "    environment:",
          "      MYSQL_ROOT_PASSWORD: ${MYSQL_ROOT_PASSWORD}",
          "",
        ].join("\n"),
      },
    ],
  },
})

export const REDIS_ADAPTER: InfraAdapter = createConfigAdapter({
  id: "redis",
  title: "Redis",
  category: "datastore",
  tools: ["redis"],
  matches: isRedisFile,
  rules: [
    {
      id: INFRA_RULE_IDS.redis.noAuth,
      require: /(?:^\s*requirepass\s+\S+|REDIS_PASSWORD|--requirepass)/m,
      message: "Redis accepts unauthenticated clients",
      evidence: ["set requirepass or REDIS_PASSWORD"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.redis.protectedModeOff,
      match: /^\s*protected-mode\s+no\b|--protected-mode\s+no/gim,
      message: "Redis protected mode is disabled",
      evidence: ["keep protected-mode yes when the store is not behind a firewall"],
      severity: "error",
    },
    {
      id: INFRA_RULE_IDS.redis.publicBind,
      match: /^\s*bind\s+(?:0\.0\.0\.0|\*)|--bind\s+(?:0\.0\.0\.0|\*)/gm,
      message: "Redis binds to every interface",
      evidence: ["bind to localhost or the private network interface"],
    },
    {
      id: INFRA_RULE_IDS.redis.noPersistence,
      require: /(?:^\s*appendonly\s+yes|^\s*save\s+\d+)/m,
      message: "Redis has no persistence configured",
      evidence: ["enable appendonly or an RDB save policy"],
      severity: "info",
      applyTo: (file) => isRedisConf(file.path),
    },
  ],
  conformance: {
    defect: [
      {
        path: "redis.conf",
        source: "bind 0.0.0.0\nprotected-mode no\n",
      },
    ],
    clean: [
      {
        path: "redis.conf",
        source: "bind 127.0.0.1\nrequirepass s3cret-strong\nappendonly yes\n",
      },
    ],
  },
})
