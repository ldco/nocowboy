/**
 * Python/Go/Rust StackPacks: detection, the three required defect classes,
 * clean-case zero false positives and the unsupported-framework hole.
 *
 * The packs' own bad/good fixtures and corpus are executed by the shared
 * conformance suite; this file proves the end-to-end run: detection, rules over
 * a file set, coverage and the report section with its evidence.
 */

import { describe, expect, test } from "bun:test"
import {
  createStackPackRegistry,
  detectStacks,
  renderStackSection,
  runStackAudit,
  stackRuleId,
  type StackDetectionInput,
  type StackSource,
} from "../../../../src/nocowboy/audit/stacks"
import { isStackManifestPath } from "../../../../src/nocowboy/audit/stacks/manifest"
import { FASTAPI_PACK } from "../../../../src/nocowboy/audit/stacks/packs/fastapi"
import { GO_NET_HTTP_PACK } from "../../../../src/nocowboy/audit/stacks/packs/go-net-http"
import { AXUM_PACK } from "../../../../src/nocowboy/audit/stacks/packs/axum"

function source(path: string, source: string): StackSource {
  return { path, source }
}

function detectionInput(files: readonly StackSource[]): StackDetectionInput {
  return {
    paths: files.map((file) => file.path),
    manifests: files.filter((file) => isStackManifestPath(file.path)),
  }
}

const FASTAPI_BAD = [
  source("pyproject.toml", '[project]\nname = "svc"\ndependencies = [\n  "fastapi>=0.115",\n]\n'),
  source(
    "app/main.py",
    ['from fastapi import FastAPI', "", "app = FastAPI()", "", '@app.get("/users")', "async def list_users():", '    return [{"id": 1}]', ""].join("\n"),
  ),
]

const FASTAPI_CLEAN = [
  source("pyproject.toml", '[project]\nname = "svc"\ndependencies = [\n  "fastapi>=0.115",\n]\n'),
  source(
    "app/main.py",
    [
      "from fastapi import FastAPI",
      "from pydantic import BaseModel",
      "",
      "app = FastAPI()",
      "",
      "class UserOut(BaseModel):",
      "    id: int",
      "",
      '@app.get("/users", response_model=list[UserOut])',
      "async def list_users() -> list[UserOut]:",
      "    return [UserOut(id=1)]",
      "",
    ].join("\n"),
  ),
]

const GO_BAD = [
  source("go.mod", "module example.com/svc\n\ngo 1.22\n\nrequire github.com/gin-gonic/gin v1.9.1\n"),
  source(
    "internal/http/server.go",
    [
      "package httpapi",
      "",
      'import "net/http"',
      "",
      "func Serve(addr string) error {",
      "    return http.ListenAndServe(addr, nil)",
      "}",
      "",
      "func Fetch(url string) (*http.Response, error) {",
      '    request, err := http.NewRequest("GET", url, nil)',
      "    if err != nil {",
      "        return nil, err",
      "    }",
      "    return http.DefaultClient.Do(request)",
      "}",
      "",
    ].join("\n"),
  ),
]

const GO_CLEAN = [
  source("go.mod", "module example.com/svc\n\ngo 1.22\n"),
  source(
    "cmd/api/main.go",
    [
      "package main",
      "",
      'import ("context"; "encoding/json"; "net/http"; "os"; "os/signal"; "time")',
      "",
      "func decode(w http.ResponseWriter, r *http.Request) error {",
      "    var payload Payload",
      "    r.Body = http.MaxBytesReader(w, r.Body, 1<<20)",
      "    return json.NewDecoder(r.Body).Decode(&payload)",
      "}",
      "",
      "func fetch(ctx context.Context, url string) (*http.Response, error) {",
      '    request, err := http.NewRequestWithContext(ctx, "GET", url, nil)',
      "    if err != nil {",
      "        return nil, err",
      "    }",
      "    return http.DefaultClient.Do(request)",
      "}",
      "",
      "func main() {",
      '    server := &http.Server{Addr: ":8080", ReadHeaderTimeout: 5 * time.Second, WriteTimeout: 10 * time.Second}',
      "    go func() {",
      "        signal.Notify(make(chan os.Signal, 1), os.Interrupt)",
      "        server.Shutdown(context.Background())",
      "    }()",
      "    server.ListenAndServe()",
      "}",
      "",
    ].join("\n"),
  ),
]

const RUST_BAD = [
  source("Cargo.toml", '[package]\nname = "api"\nversion = "0.1.0"\n\n[dependencies]\naxum = "0.7"\n'),
  source(
    "src/handlers/users.rs",
    [
      "pub async fn get_user(state: State<AppState>, id: i64) -> UserOut {",
      "    let user = state.users.get(id).await.unwrap();",
      "    UserOut::from(user)",
      "}",
      "",
      "pub async fn load(path: &str) -> Result<String, ApiError> {",
      "    let body = std::fs::read_to_string(path)?;",
      "    Ok(body)",
      "}",
      "",
    ].join("\n"),
  ),
]

const RUST_CLEAN = [
  source("Cargo.toml", '[package]\nname = "api"\nversion = "0.1.0"\n\n[dependencies]\naxum = "0.7"\n'),
  source(
    "src/handlers/users.rs",
    [
      "use axum::{extract::State, Json};",
      "use std::sync::Arc;",
      "",
      "pub async fn create_user(State(state): State<Arc<AppState>>, Json(payload): Json<CreateUser>) -> Result<Json<UserOut>, ApiError> {",
      "    let user = state.users.insert(payload).await?;",
      "    Ok(Json(user))",
      "}",
      "",
    ].join("\n"),
  ),
]

const GPUI_PROJECT = [
  source("Cargo.toml", '[package]\nname = "ui"\nversion = "0.1.0"\n\n[dependencies]\ngpui = "0.2"\n'),
  source("src/main.rs", "fn main() {}\n"),
]

const DJANGO_PROJECT = [
  source("pyproject.toml", '[project]\nname = "site"\ndependencies = [\n  "django>=5.0",\n]\n'),
  source("app/views.py", "from django.http import HttpResponse\n\ndef index(request):\n    return HttpResponse('ok')\n"),
]

const registry = createStackPackRegistry()

describe("Python/Go/Rust detection", () => {
  test("FastAPI is detected from pyproject.toml and reported checked", async () => {
    const detection = detectStacks(detectionInput(FASTAPI_BAD))
    const fastapi = detection.stacks.find((stack) => stack.id === "fastapi")
    if (!fastapi) throw new Error("FastAPI was not detected")
    expect(fastapi.evidence.some((entry) => entry.includes("declares fastapi"))).toBe(true)

    const result = await runStackAudit({ registry, detection: detectionInput(FASTAPI_BAD), files: FASTAPI_BAD })
    const row = result.coverage.find((entry) => entry.id === "fastapi")
    expect(row?.status).toBe("checked")
    expect(row?.ranRules).toContain(stackRuleId("fastapi", "route-without-response-model"))
  })

  test("Go net/http is detected from go.mod and Gin from its dependency", () => {
    const detection = detectStacks(detectionInput(GO_BAD))
    const ids = detection.stacks.map((stack) => stack.id)
    expect(ids).toContain("go-net-http")
    expect(ids).toContain("gin")
  })

  test("Axum is detected from Cargo.toml and reported checked", async () => {
    const detection = detectStacks(detectionInput(RUST_BAD))
    expect(detection.stacks.map((stack) => stack.id)).toContain("axum")
    const result = await runStackAudit({ registry, detection: detectionInput(RUST_BAD), files: RUST_BAD })
    const row = result.coverage.find((entry) => entry.id === "axum")
    expect(row?.status).toBe("checked")
    expect(row?.language).toBe("rust")
  })
})

describe("required defect classes", () => {
  test("FastAPI without a response model is flagged", async () => {
    const result = await runStackAudit({ registry, detection: detectionInput(FASTAPI_BAD), files: FASTAPI_BAD })
    const finding = result.findings.find((entry) => entry.ruleId === stackRuleId("fastapi", "route-without-response-model"))
    expect(finding?.path).toBe("app/main.py")
    expect(finding?.evidence[0]).toContain("list_users")
  })

  test("Go without timeouts and without a request context is flagged", async () => {
    const result = await runStackAudit({ registry, detection: detectionInput(GO_BAD), files: GO_BAD })
    const rules = new Set(result.findings.map((entry) => entry.ruleId))
    expect(rules.has(stackRuleId("go-net-http", "server-without-timeouts"))).toBe(true)
    expect(rules.has(stackRuleId("go-net-http", "request-without-context"))).toBe(true)
    expect(rules.has(stackRuleId("go-net-http", "no-graceful-shutdown"))).toBe(true)
  })

  test("Rust unwrap and blocking calls in async are flagged", async () => {
    const result = await runStackAudit({ registry, detection: detectionInput(RUST_BAD), files: RUST_BAD })
    const rules = new Set(result.findings.map((entry) => entry.ruleId))
    expect(rules.has(stackRuleId("axum", "unwrap-panic"))).toBe(true)
    expect(rules.has(stackRuleId("axum", "blocking-in-async"))).toBe(true)
  })
})

describe("honesty: clean cases and unsupported frameworks", () => {
  test("clean FastAPI, Go net/http and Axum projects produce no finding", async () => {
    for (const project of [FASTAPI_CLEAN, GO_CLEAN, RUST_CLEAN]) {
      const result = await runStackAudit({ registry, detection: detectionInput(project), files: project })
      expect(result.findings).toEqual([])
    }
  })

  test("a Rust GUI framework without its own pack stays declared and unchecked", async () => {
    const result = await runStackAudit({
      registry,
      detection: detectionInput(GPUI_PROJECT),
      files: GPUI_PROJECT,
    })
    const row = result.coverage.find((entry) => entry.id === "gpui")
    expect(row?.status).toBe("unchecked")
    expect(row?.reason).toContain("gpui")
  })

  test("an unsupported Python framework is unchecked with its name", async () => {
    const result = await runStackAudit({
      registry,
      detection: detectionInput(DJANGO_PROJECT),
      files: DJANGO_PROJECT,
    })
    const row = result.coverage.find((entry) => entry.id === "django")
    expect(row?.status).toBe("unchecked")
    expect(row?.reason).toContain("django")
    expect(result.findings).toEqual([])
  })
})

describe("pack fixtures and report evidence", () => {
  test("FastAPI, Go net/http and Axum rules fire on bad and stay silent on good", () => {
    for (const pack of [FASTAPI_PACK, GO_NET_HTTP_PACK, AXUM_PACK]) {
      for (const rule of pack.rules) {
        expect(rule.match({ path: rule.examples.path, source: rule.examples.bad }).length).toBeGreaterThan(0)
        expect(rule.match({ path: rule.examples.path, source: rule.examples.good })).toEqual([])
      }
    }
  })

  test("the stack report carries the detection evidence", async () => {
    const result = await runStackAudit({ registry, detection: detectionInput(FASTAPI_BAD), files: FASTAPI_BAD })
    const text = renderStackSection(result.coverage).join("\n")
    expect(text).toContain("| pack |")
    expect(text).toContain("evidence")
    expect(text).toContain("pyproject.toml declares fastapi")
    expect(text).toContain("checked")
  })
})
