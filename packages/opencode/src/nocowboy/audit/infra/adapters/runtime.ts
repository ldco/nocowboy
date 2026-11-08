/**
 * systemd runtime adapter.
 *
 * A service unit is a small process contract: who runs it, whether it restarts,
 * and what it is allowed to consume. The checks are the ones a unit file can
 * prove; supervisor and cron stay detected-but-unchecked until they gain an
 * adapter.
 */

import { createConfigAdapter } from "../config-adapter"
import { INFRA_RULE_IDS } from "../rules"
import type { InfraAdapter } from "../types"
import { isSystemdPath } from "../detect"

const isServiceUnit = (path: string): boolean => path.endsWith(".service")

export const SYSTEMD_ADAPTER: InfraAdapter = createConfigAdapter({
  id: "systemd",
  title: "systemd",
  category: "runtime",
  tools: ["systemd"],
  matches: (file) => isSystemdPath(file.path),
  rules: [
    {
      id: INFRA_RULE_IDS.systemd.rootUser,
      require: /^\s*User\s*=\s*(?!root\b)\S+/m,
      message: "the service unit runs as root",
      evidence: ["set User= to an unprivileged account"],
      applyTo: (file) => isServiceUnit(file.path),
    },
    {
      id: INFRA_RULE_IDS.systemd.missingRestart,
      require: /^\s*Restart\s*=\s*(?:always|on-failure|on-abnormal)\b/m,
      message: "the service unit has no restart policy",
      evidence: ["a crashed service stays down without Restart="],
      applyTo: (file) => isServiceUnit(file.path),
    },
    {
      id: INFRA_RULE_IDS.systemd.noHardening,
      require: /(?:NoNewPrivileges\s*=\s*true|ProtectSystem\s*=|PrivateTmp\s*=\s*true)/m,
      message: "the service unit applies no sandboxing directive",
      evidence: ["set NoNewPrivileges/ProtectSystem/PrivateTmp"],
      severity: "info",
      applyTo: (file) => isServiceUnit(file.path),
    },
    {
      id: INFRA_RULE_IDS.systemd.unboundedMemory,
      require: /(?:MemoryMax|MemoryLimit)\s*=/m,
      message: "the service unit has no memory bound",
      evidence: ["set MemoryMax= to keep the unit from starving the host"],
      severity: "info",
      applyTo: (file) => isServiceUnit(file.path),
    },
  ],
  conformance: {
    defect: [
      {
        path: "app.service",
        source: "[Unit]\nDescription=api\n\n[Service]\nExecStart=/usr/bin/api\n",
      },
    ],
    clean: [
      {
        path: "app.service",
        source: [
          "[Unit]",
          "Description=api",
          "",
          "[Service]",
          "User=api",
          "ExecStart=/usr/bin/api",
          "Restart=always",
          "NoNewPrivileges=true",
          "MemoryMax=512M",
          "",
        ].join("\n"),
      },
    ],
  },
})
