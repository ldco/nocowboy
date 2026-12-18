# Security

## Reporting a vulnerability

Please email your findings to [fabrica22@yandex.ru](mailto:fabrica22@yandex.ru) with
`NoCowboy security` in the subject. We will acknowledge the report and work with you
to resolve the issue. Please do not open public issues for vulnerabilities.

We do not accept AI-generated security reports. We receive a large number of these
and cannot review them all. If you submit one, it will be an automatic ban from the
project.

## Threat Model

### Overview

NoCowboy is a terminal AI developer harness that runs locally on your machine. It
provides an agent system with access to powerful tools: shell execution, file
operations and web access.

### No sandbox

NoCowboy does **not** isolate the agent from your machine. The permission system is
a UX feature that helps you see what the agent is doing — it prompts for confirmation
before executing commands, writing files, etc. — but it is not a security boundary.
The `/sandbox` command is a workflow template (checkpoint, diff, confirm, apply),
not OS-level isolation.

If you need true isolation, run NoCowboy inside a container or VM and give it access
only to the workspace it needs.

### Server mode

Server mode is opt-in. When enabled, set `NOCOWBOY_SERVER_PASSWORD` to require HTTP
Basic auth; without it the server refuses to start unless `--allow-insecure` is
passed (insecure; prefer an SSH tunnel). Securing the machine and the network is the
end user's responsibility.

### Out of scope

| Category | Rationale |
|---|---|
| **Server access when opted in** | Enabling server mode makes its API reachable by design |
| **Permission prompts accepted by the user** | The permission system is not a sandbox |
| **LLM provider data handling** | Data sent to your configured provider is governed by its policy |
| **MCP server behaviour** | External MCP servers you configure are outside the trust boundary |
| **Malicious config files** | Users control their own config |
