/**
 * JVM/PHP/Ruby/.NET StackPacks: detection, the required defect classes, clean
 * cases with zero false positives, the unsupported-framework hole, the measured
 * semantic prompt budget, and the report section with its evidence.
 *
 * The packs' own bad/good fixtures and corpus are executed by the shared
 * conformance suite when the registry loads each pack; this file proves the
 * end-to-end run: detection from a real manifest, rules over a file set,
 * coverage status and the rendered evidence.
 */

import { describe, expect, test } from "bun:test"
import {
  createStackPackRegistry,
  detectStacks,
  renderStackSection,
  renderStackSummary,
  runStackAudit,
  scanStack,
  stackCatalogEntry,
  stackRuleId,
  type StackDetectionInput,
  type StackPack,
  type StackSource,
} from "../../../../src/nocowboy/audit/stacks"
import { isStackManifestPath } from "../../../../src/nocowboy/audit/stacks/manifest"
import { SPRING_PACK } from "../../../../src/nocowboy/audit/stacks/packs/spring"
import { LARAVEL_PACK } from "../../../../src/nocowboy/audit/stacks/packs/laravel"
import { RAILS_PACK } from "../../../../src/nocowboy/audit/stacks/packs/rails"
import { DOTNET_PACK } from "../../../../src/nocowboy/audit/stacks/packs/dotnet"
import {
  FRANKENPHP_PACK,
  LARAVEL_OCTANE_PACK,
  ROADRUNNER_PACK,
  SWOOLE_PACK,
} from "../../../../src/nocowboy/audit/stacks/packs/php-runtime"

function source(path: string, source: string): StackSource {
  return { path, source }
}

function detectionInput(files: readonly StackSource[]): StackDetectionInput {
  return {
    paths: files.map((file) => file.path),
    manifests: files.filter((file) => isStackManifestPath(file.path)),
  }
}

const registry = createStackPackRegistry()

const SPRING_POM = `<project>
  <modelVersion>4.0.0</modelVersion>
  <dependencies>
    <dependency>
      <groupId>org.springframework.boot</groupId>
      <artifactId>spring-boot-starter-web</artifactId>
    </dependency>
  </dependencies>
</project>
`

const SPRING_BAD = [
  source("pom.xml", SPRING_POM),
  source(
    "src/main/java/com/example/order/OrderService.java",
    [
      "public List<ItemView> items(List<Order> orders) {",
      "  List<ItemView> out = new ArrayList<>();",
      "  for (Order order : orders) {",
      "    for (Item item : itemRepository.findByOrderId(order.getId())) {",
      "      out.add(new ItemView(item));",
      "    }",
      "  }",
      "  return out;",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/main/java/com/example/admin/AdminUserController.java",
    [
      "@RestController",
      '@RequestMapping("/api/admin")',
      "public class AdminUserController {",
      '  @GetMapping("/users")',
      "  public List<User> users() {",
      "    return userRepository.findAll();",
      "  }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/main/java/com/example/user/UserController.java",
    [
      "@RestController",
      "public class UserController {",
      '  @PostMapping("/users")',
      "  public User create(@RequestBody CreateUserRequest request) {",
      "    return userService.create(request);",
      "  }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/main/java/com/example/config/ClockConfig.java",
    ["@Configuration", "public class ClockConfig {", "  @Autowired", "  private Clock clock;", "}", ""].join("\n"),
  ),
]

const SPRING_CLEAN = [
  source("pom.xml", SPRING_POM),
  source(
    "src/main/java/com/example/order/OrderService.java",
    [
      "@Service",
      "public class OrderService {",
      "  private final OrderRepository orders;",
      "",
      "  public OrderService(OrderRepository orders) {",
      "    this.orders = orders;",
      "  }",
      "",
      "  public List<ItemView> items(List<Order> orders) {",
      "    List<Long> ids = orders.stream().map(Order::getId).toList();",
      "    List<Item> items = itemRepository.findAllByOrderIdIn(ids);",
      "    List<ItemView> out = new ArrayList<>();",
      "    for (Item item : items) {",
      "      out.add(new ItemView(item));",
      "    }",
      "    return out;",
      "  }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/main/java/com/example/admin/AdminUserController.java",
    [
      "@RestController",
      '@RequestMapping("/api/admin")',
      "@PreAuthorize(\"hasRole('ADMIN')\")",
      "public class AdminUserController {",
      '  @GetMapping("/users")',
      "  public List<User> users() {",
      "    return userRepository.findAll();",
      "  }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/main/java/com/example/user/UserController.java",
    [
      "@RestController",
      "public class UserController {",
      '  @PostMapping("/users")',
      "  public User create(@Valid @RequestBody CreateUserRequest request) {",
      "    return userService.create(request);",
      "  }",
      "}",
      "",
    ].join("\n"),
  ),
]

const LARAVEL_COMPOSER = `{"require":{"php":"^8.2","laravel/framework":"^11.0"}}`

const LARAVEL_BAD = [
  source("composer.json", LARAVEL_COMPOSER),
  source(
    "app/Http/Controllers/UserController.php",
    [
      "<?php",
      "",
      "namespace App\\Http\\Controllers;",
      "",
      "use App\\Models\\User;",
      "use Illuminate\\Http\\Request;",
      "",
      "class UserController extends Controller",
      "{",
      "    public function store(Request $request)",
      "    {",
      "        return User::create($request->all());",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "app/Http/Middleware/VerifyCsrfToken.php",
    [
      "<?php",
      "",
      "namespace App\\Http\\Middleware;",
      "",
      "class VerifyCsrfToken extends Middleware",
      "{",
      "    protected $except = ['*'];",
      "}",
      "",
    ].join("\n"),
  ),
]

const LARAVEL_CLEAN = [
  source("composer.json", LARAVEL_COMPOSER),
  source(
    "app/Http/Controllers/UserController.php",
    [
      "<?php",
      "",
      "namespace App\\Http\\Controllers;",
      "",
      "use App\\Http\\Requests\\StoreUserRequest;",
      "use App\\Models\\User;",
      "",
      "class UserController extends Controller",
      "{",
      "    public function store(StoreUserRequest $request)",
      "    {",
      "        return User::create($request->validated());",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "app/Http/Middleware/VerifyCsrfToken.php",
    ["<?php", "", "class VerifyCsrfToken extends Middleware", "{", "    protected $except = [];", "}", ""].join("\n"),
  ),
]

const RAILS_GEMFILE = 'gem "rails", "~> 7.1"\n'

const RAILS_BAD = [
  source("Gemfile", RAILS_GEMFILE),
  source(
    "app/controllers/posts_controller.rb",
    [
      "class PostsController < ApplicationController",
      "  def index",
      "    @posts = Post.all",
      "    @titles = []",
      "    @posts.each do |post|",
      "      @titles << post.comments.count",
      "    end",
      "  end",
      "end",
      "",
    ].join("\n"),
  ),
  source(
    "app/controllers/users_controller.rb",
    [
      "class UsersController < ApplicationController",
      "  def create",
      "    User.create(params[:user])",
      "  end",
      "end",
      "",
    ].join("\n"),
  ),
]

const RAILS_CLEAN = [
  source("Gemfile", RAILS_GEMFILE),
  source(
    "app/controllers/posts_controller.rb",
    [
      "class PostsController < ApplicationController",
      "  def index",
      "    @posts = Post.includes(:comments).all",
      "    @titles = []",
      "    @posts.each do |post|",
      "      @titles << post.comments.size",
      "    end",
      "  end",
      "end",
      "",
    ].join("\n"),
  ),
  source(
    "app/controllers/users_controller.rb",
    [
      "class UsersController < ApplicationController",
      "  def create",
      "    User.create(params.require(:user).permit(:name, :email))",
      "  end",
      "end",
      "",
    ].join("\n"),
  ),
]

const DOTNET_CSPROJ = `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net8.0</TargetFramework>
  </PropertyGroup>
</Project>
`

const DOTNET_BAD = [
  source("src/Api/Api.csproj", DOTNET_CSPROJ),
  source(
    "src/Api/Services/OrderService.cs",
    [
      "public async Task<List<ItemView>> ItemsAsync(List<Order> orders)",
      "{",
      "    var list = new List<ItemView>();",
      "    foreach (var order in orders)",
      "    {",
      "        var items = await _db.Items.Where(i => i.OrderId == order.Id).ToListAsync();",
      "        list.AddRange(items.Select(i => new ItemView(i)));",
      "    }",
      "    return list;",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/Api/Controllers/AdminUsersController.cs",
    [
      "[ApiController]",
      '[Route("api/[controller]")]',
      "public class AdminUsersController : ControllerBase",
      "{",
      '    [HttpGet("admin/users")]',
      "    public IActionResult List() => Ok(_db.Users.ToList());",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/Api/Services/OrderNotifier.cs",
    [
      "public class OrderNotifier",
      "{",
      "    public async void Send(Order order)",
      "    {",
      "        await _mailer.SendAsync(order);",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/Api/Services/OrderCount.cs",
    [
      "public class OrderCount",
      "{",
      "    public int Count()",
      "    {",
      "        return _db.Orders.CountAsync().Result;",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
]

const DOTNET_CLEAN = [
  source("src/Api/Api.csproj", DOTNET_CSPROJ),
  source(
    "src/Api/Services/OrderService.cs",
    [
      "public async Task<List<ItemView>> ItemsAsync(List<Order> orders)",
      "{",
      "    var ids = orders.Select(o => o.Id).ToList();",
      "    var items = await _db.Items.Include(i => i.Order).Where(i => ids.Contains(i.OrderId)).ToListAsync();",
      "    return items.Select(i => new ItemView(i)).ToList();",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/Api/Controllers/AdminUsersController.cs",
    [
      "[ApiController]",
      '[Authorize(Roles = "Admin")]',
      '[Route("api/[controller]")]',
      "public class AdminUsersController : ControllerBase",
      "{",
      '    [HttpGet("admin/users")]',
      "    public IActionResult List() => Ok(_db.Users.ToList());",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/Api/Services/OrderReport.cs",
    [
      "public sealed class OrderReport",
      "{",
      "    public List<Item> Build(List<Order> orders)",
      "    {",
      "        var result = new List<Item>();",
      "        foreach (var order in orders)",
      "        {",
      "            var active = order.Items.Where(i => i.Active).ToList();",
      "            result.AddRange(active);",
      "        }",
      "        return result;",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/Api/Services/PaymentReader.cs",
    [
      "public sealed class PaymentReader",
      "{",
      "    public PaymentResult Read(PaymentResponse response)",
      "    {",
      "        return response.Result;",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
]

const ROADRUNNER_PROJECT = [
  source("composer.json", '{"require":{"spiral/roadrunner-worker":"^3.0"}}'),
  source(
    "worker.php",
    [
      "<?php",
      "",
      "use Spiral\\RoadRunner\\Worker;",
      "",
      "$worker = Worker::create();",
      "",
      "while (true) {",
      "    $payload = $worker->waitPayload();",
      "    $worker->respond('ok');",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/Worker/RequestState.php",
    [
      "<?php",
      "",
      "final class RequestState",
      "{",
      "    public static $request;",
      "",
      "    public function remember($request): void",
      "    {",
      "        self::$request = $request;",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/Worker/Retry.php",
    [
      "<?php",
      "",
      "final class Retry",
      "{",
      "    public function backoff(int $attempt): void",
      "    {",
      "        sleep(min($attempt, 5));",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
]

const ROADRUNNER_CLEAN = [
  source("composer.json", '{"require":{"spiral/roadrunner-worker":"^3.0"}}'),
  source(
    "worker.php",
    [
      "<?php",
      "",
      "use Spiral\\RoadRunner\\Worker;",
      "",
      "$worker = Worker::create();",
      "",
      "while ($payload = $worker->waitPayload()) {",
      "    $worker->respond('ok');",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/Worker/RequestState.php",
    [
      "<?php",
      "",
      "final class RequestState",
      "{",
      "    public function remember($request): array",
      "    {",
      "        return ['id' => $request->getId()];",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
]

const FRANKENPHP_PROJECT = [
  source("composer.json", '{"require":{"dunglas/frankenphp":"^1.0"}}'),
  source(
    "frankenphp-worker.php",
    [
      "<?php",
      "",
      "require_once __DIR__ . '/vendor/autoload.php';",
      "",
      "$handler = require __DIR__ . '/public/index.php';",
      "",
      "while (true) {",
      "    frankenphp_handle_request($handler);",
      "}",
      "",
    ].join("\n"),
  ),
  source("public/index.php", ["<?php", "", "$GLOBALS['tenant'] = $request->getAttribute('tenant');", ""].join("\n")),
  source(
    "src/Http/SlowEndpoint.php",
    [
      "<?php",
      "",
      "final class SlowEndpoint",
      "{",
      "    public function wait(): void",
      "    {",
      "        usleep(250000);",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
]

const FRANKENPHP_CLEAN = [
  source("composer.json", '{"require":{"dunglas/frankenphp":"^1.0"}}'),
  source(
    "frankenphp-worker.php",
    [
      "<?php",
      "",
      "require_once __DIR__ . '/vendor/autoload.php';",
      "",
      "$handler = require __DIR__ . '/public/index.php';",
      "",
      "while (frankenphp_handle_request($handler)) {",
      "    $handler->reset();",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "public/index.php",
    ["<?php", "", "$tenant = $request->getAttribute('tenant');", "$response->setHeader('X-Tenant', $tenant);", ""].join("\n"),
  ),
]

const SWOOLE_PROJECT = [
  source("composer.json", '{"require":{"ext-swoole":"*"}}'),
  source(
    "server.php",
    [
      "<?php",
      "",
      "$server = new Swoole\\Http\\Server('0.0.0.0', 9501);",
      "",
      "$server->on('request', function ($request, $response): void {",
      "    $response->end('ok');",
      "});",
      "",
      "$server->start();",
      "",
    ].join("\n"),
  ),
  source(
    "src/CurrentUser.php",
    [
      "<?php",
      "",
      "final class CurrentUser",
      "{",
      "    public static $user;",
      "",
      "    public function bind($request): void",
      "    {",
      "        self::$user = $request->getData();",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "src/Fetch.php",
    [
      "<?php",
      "",
      "use Swoole\\Coroutine;",
      "",
      "final class Fetch",
      "{",
      "    public function run(): void",
      "    {",
      "        Coroutine::create(function (): void {",
      "            sleep(1);",
      "        });",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
]

const SWOOLE_CLEAN = [
  source("composer.json", '{"require":{"ext-swoole":"*"}}'),
  source(
    "server.php",
    [
      "<?php",
      "",
      "$server = new Swoole\\Http\\Server('0.0.0.0', 9501);",
      "",
      "$server->on('request', function ($request, $response): void {",
      "    $response->end('ok');",
      "});",
      "",
      "$server->on('Shutdown', function (): void {",
      "    cleanup();",
      "});",
      "",
      "$server->start();",
      "",
    ].join("\n"),
  ),
  source(
    "src/Fetch.php",
    [
      "<?php",
      "",
      "use Swoole\\Coroutine;",
      "",
      "final class Fetch",
      "{",
      "    public function run(): void",
      "    {",
      "        Coroutine::create(function (): void {",
      "            Coroutine::sleep(1);",
      "        });",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
]

const OCTANE_PROJECT = [
  source("composer.json", '{"require":{"laravel/framework":"^11.0","laravel/octane":"^2.0"}}'),
  source("config/octane.php", "<?php\n\nreturn ['server' => 'frankenphp'];\n"),
  source(
    "octane-worker.php",
    [
      "<?php",
      "",
      "require __DIR__ . '/vendor/autoload.php';",
      "",
      "$app = require_once __DIR__ . '/bootstrap/app.php';",
      "",
      "while (true) {",
      "    $app->handle(request());",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "app/Services/TenantState.php",
    [
      "<?php",
      "",
      "namespace App\\Services;",
      "",
      "final class TenantState",
      "{",
      "    private static $tenant;",
      "",
      "    public function capture($request): void",
      "    {",
      "        self::$tenant = $request->user()->tenant;",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "app/Jobs/Report.php",
    [
      "<?php",
      "",
      "namespace App\\Jobs;",
      "",
      "final class Report",
      "{",
      "    public function build(): void",
      "    {",
      "        sleep(3);",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
]

const OCTANE_CLEAN = [
  source("composer.json", '{"require":{"laravel/framework":"^11.0","laravel/octane":"^2.0"}}'),
  source("config/octane.php", "<?php\n\nreturn ['server' => 'swoole'];\n"),
  source(
    "octane-worker.php",
    [
      "<?php",
      "",
      "require __DIR__ . '/vendor/autoload.php';",
      "",
      "$app = require_once __DIR__ . '/bootstrap/app.php';",
      "$running = true;",
      "",
      "pcntl_signal(SIGTERM, function () use (&$running): void {",
      "    $running = false;",
      "});",
      "",
      "while ($running) {",
      "    $app->handle(request());",
      "}",
      "",
    ].join("\n"),
  ),
  source(
    "app/Services/TenantState.php",
    [
      "<?php",
      "",
      "namespace App\\Services;",
      "",
      "final class TenantState",
      "{",
      "    public function capture($request): array",
      "    {",
      "        return ['tenant' => $request->user()->tenant];",
      "    }",
      "}",
      "",
    ].join("\n"),
  ),
]

const SYMFONY_PROJECT = [
  source("composer.json", '{"require":{"symfony/framework-bundle":"^7.0"}}'),
  source("src/Controller/HomeController.php", "<?php\n\nclass HomeController\n{\n}\n"),
]

const NEW_PACKS: readonly StackPack[] = [
  SPRING_PACK,
  LARAVEL_PACK,
  RAILS_PACK,
  DOTNET_PACK,
  ROADRUNNER_PACK,
  FRANKENPHP_PACK,
  SWOOLE_PACK,
  LARAVEL_OCTANE_PACK,
]

/** Chars of the rendered stack recipe; the prompt budget is a gate, not prose. */
function promptChars(pack: StackPack): number {
  return [pack.title, ...pack.semantic.focus, ...pack.semantic.idioms, ...pack.semantic.contextRecipe].join("\n").length
}

const STACK_PROMPT_CHAR_BUDGET = 2400

describe("JVM/PHP/Ruby/.NET detection", () => {
  test("Spring Boot is detected from a Maven starter and from a Gradle coordinate", () => {
    const maven = detectStacks(detectionInput(SPRING_BAD))
    const spring = maven.stacks.find((stack) => stack.id === "spring-boot")
    if (!spring) throw new Error("Spring Boot was not detected from pom.xml")
    expect(spring.language).toBe("java")
    expect(spring.evidence.some((entry) => entry.includes("declares spring-boot-starter-web"))).toBe(true)

    const gradle = detectStacks(
      detectionInput([
        source("build.gradle.kts", 'dependencies {\n  implementation("org.springframework.boot:spring-boot-starter-webflux")\n}\n'),
        source("src/main/kotlin/Application.kt", "fun main() {}\n"),
      ]),
    )
    const kotlin = gradle.stacks.find((stack) => stack.id === "spring-boot")
    if (!kotlin) throw new Error("Spring Boot was not detected from build.gradle.kts")
    expect(kotlin.evidence.some((entry) => entry.includes("spring-boot-starter-webflux"))).toBe(true)
  })

  test("Laravel, Rails and .NET are detected from their manifests", () => {
    const laravel = detectStacks(detectionInput(LARAVEL_BAD))
    expect(laravel.stacks.map((stack) => stack.id)).toContain("laravel")
    expect(laravel.stacks.find((stack) => stack.id === "laravel")?.language).toBe("php")

    const rails = detectStacks(detectionInput(RAILS_BAD))
    expect(rails.stacks.map((stack) => stack.id)).toContain("rails")
    expect(rails.stacks.find((stack) => stack.id === "rails")?.language).toBe("ruby")

    const dotnet = detectStacks(detectionInput(DOTNET_BAD))
    const net = dotnet.stacks.find((stack) => stack.id === "dotnet")
    if (!net) throw new Error(".NET was not detected from the project SDK")
    expect(net.language).toBe("csharp")
    expect(net.evidence.some((entry) => entry.includes("Microsoft.NET.Sdk.Web"))).toBe(true)
  })

  test("RoadRunner, FrankenPHP, Swoole and Laravel Octane are detected", () => {
    const cases: readonly [readonly StackSource[], string][] = [
      [ROADRUNNER_PROJECT, "roadrunner"],
      [FRANKENPHP_PROJECT, "frankenphp"],
      [SWOOLE_PROJECT, "swoole"],
      [OCTANE_PROJECT, "laravel-octane"],
    ]
    for (const [files, id] of cases) {
      const detection = detectStacks(detectionInput(files))
      expect(detection.stacks.map((stack) => stack.id)).toContain(id)
    }
  })
})

describe("required defect classes", () => {
  test("Spring: JPA N+1, admin without auth, field injection and an unvalidated body", async () => {
    const result = await runStackAudit({ registry, detection: detectionInput(SPRING_BAD), files: SPRING_BAD })
    const ids = result.findings.map((finding) => finding.ruleId).sort()
    expect(ids).toEqual([
      stackRuleId("spring-boot", "admin-route-no-auth"),
      stackRuleId("spring-boot", "field-injection"),
      stackRuleId("spring-boot", "jpa-n-plus-one"),
      stackRuleId("spring-boot", "unvalidated-request-body"),
    ])
    const nPlusOne = result.findings.find((finding) => finding.ruleId === stackRuleId("spring-boot", "jpa-n-plus-one"))
    expect(nPlusOne?.path).toBe("src/main/java/com/example/order/OrderService.java")
    expect(nPlusOne?.evidence[0]).toContain("findByOrderId")
    expect(result.coverage.find((entry) => entry.id === "spring-boot")?.status).toBe("checked")
  })

  test("Laravel: mass assignment is flagged with its evidence", async () => {
    const result = await runStackAudit({ registry, detection: detectionInput(LARAVEL_BAD), files: LARAVEL_BAD })
    const mass = result.findings.find((finding) => finding.ruleId === stackRuleId("laravel", "mass-assignment"))
    expect(mass?.path).toBe("app/Http/Controllers/UserController.php")
    expect(mass?.evidence[0]).toContain("$request->all()")
    const csrf = result.findings.find((finding) => finding.ruleId === stackRuleId("laravel", "csrf-except-wildcard"))
    expect(csrf?.path).toBe("app/Http/Middleware/VerifyCsrfToken.php")
  })

  test("Laravel: `env()` in `bootstrap/` is application code, a named CSRF exemption is not", async () => {
    const files = [
      source("composer.json", LARAVEL_COMPOSER),
      source("bootstrap/app.php", ["<?php", "", "$key = env('APP_KEY');", ""].join("\n")),
      source(
        "app/Http/Middleware/VerifyCsrfToken.php",
        [
          "<?php",
          "",
          "class VerifyCsrfToken extends Middleware",
          "{",
          "    protected $except = ['stripe/webhook'];",
          "}",
          "",
        ].join("\n"),
      ),
    ]
    const result = await runStackAudit({ registry, detection: detectionInput(files), files })
    expect(result.findings.map((finding) => finding.ruleId)).toEqual([
      stackRuleId("laravel", "env-outside-config"),
    ])
    expect(result.findings[0]?.path).toBe("bootstrap/app.php")
  })

  test("Rails: a loop over an association and unpermitted params are flagged", async () => {
    const result = await runStackAudit({ registry, detection: detectionInput(RAILS_BAD), files: RAILS_BAD })
    const ids = result.findings.map((finding) => finding.ruleId).sort()
    expect(ids).toEqual([stackRuleId("rails", "n-plus-one"), stackRuleId("rails", "strong-params")])
    const nPlusOne = result.findings.find((finding) => finding.ruleId === stackRuleId("rails", "n-plus-one"))
    expect(nPlusOne?.evidence[0]).toContain("post.comments.count")
  })

  test(".NET: EF N+1, admin without authorization, async void and a blocking wait", async () => {
    const result = await runStackAudit({ registry, detection: detectionInput(DOTNET_BAD), files: DOTNET_BAD })
    const ids = result.findings.map((finding) => finding.ruleId).sort()
    expect(ids).toEqual([
      stackRuleId("dotnet", "admin-route-no-auth"),
      stackRuleId("dotnet", "async-void"),
      stackRuleId("dotnet", "ef-n-plus-one"),
      stackRuleId("dotnet", "sync-over-async"),
    ])
    const ef = result.findings.find((finding) => finding.ruleId === stackRuleId("dotnet", "ef-n-plus-one"))
    expect(ef?.evidence[0]).toContain("Where")
  })

  test("Kotlin `forEach` and a C# `for` loop are loops for the N+1 rules", async () => {
    const kotlin = [
      source("pom.xml", SPRING_POM),
      source(
        "src/main/kotlin/com/example/OrderFacade.kt",
        [
          "class OrderFacade(private val items: ItemRepository) {",
          "    fun load(orders: List<Order>) {",
          "        orders.forEach { order ->",
          "            items.findByOrderId(order.id)",
          "        }",
          "    }",
          "}",
          "",
        ].join("\n"),
      ),
    ]
    const spring = await runStackAudit({ registry, detection: detectionInput(kotlin), files: kotlin })
    expect(spring.findings.map((finding) => finding.ruleId)).toContain(stackRuleId("spring-boot", "jpa-n-plus-one"))

    const csharp = [
      source("src/Api/Api.csproj", DOTNET_CSPROJ),
      source(
        "src/Api/Services/OrderBatch.cs",
        [
          "public async Task<List<ItemView>> ItemsAsync(int[] ids)",
          "{",
          "    var list = new List<ItemView>();",
          "    for (var index = 0; index < ids.Length; index++)",
          "    {",
          "        var order = await _db.Orders.FirstOrDefaultAsync(o => o.Id == ids[index]);",
          "        list.Add(new ItemView(order));",
          "    }",
          "    return list;",
          "}",
          "",
        ].join("\n"),
      ),
    ]
    const net = await runStackAudit({ registry, detection: detectionInput(csharp), files: csharp })
    expect(net.findings.map((finding) => finding.ruleId)).toContain(stackRuleId("dotnet", "ef-n-plus-one"))
  })

  test("Swoole: a WebSocket server without a shutdown hook is flagged", async () => {
    const files = [
      source("composer.json", '{"require":{"ext-swoole":"*"}}'),
      source(
        "server.php",
        [
          "<?php",
          "",
          "$server = new Swoole\\WebSocket\\Server('0.0.0.0', 9502);",
          "$server->on('message', function ($server, $frame): void {});",
          "$server->start();",
          "",
        ].join("\n"),
      ),
    ]
    const result = await runStackAudit({ registry, detection: detectionInput(files), files })
    const shutdown = result.findings.find(
      (finding) => finding.ruleId === stackRuleId("swoole", "missing-graceful-shutdown"),
    )
    expect(shutdown?.path).toBe("server.php")
    expect(shutdown?.evidence[0]).toContain("WebSocket")
  })

  test("long-lived PHP workers: state leakage, blocking and no graceful shutdown", async () => {
    const cases: readonly [readonly StackSource[], string][] = [
      [ROADRUNNER_PROJECT, "roadrunner"],
      [FRANKENPHP_PROJECT, "frankenphp"],
      [SWOOLE_PROJECT, "swoole"],
      [OCTANE_PROJECT, "laravel-octane"],
    ]
    for (const [files, id] of cases) {
      const result = await runStackAudit({ registry, detection: detectionInput(files), files })
      const own = result.findings.filter((finding) => finding.ruleId.startsWith(`stack/${id}/`))
      const ids = own.map((finding) => finding.ruleId).sort()
      expect(ids).toEqual([
        stackRuleId(id, "blocking-in-worker"),
        stackRuleId(id, "missing-graceful-shutdown"),
        stackRuleId(id, "worker-state-leak"),
      ])
    }
  })
})

describe("honesty: clean cases and unsupported frameworks", () => {
  test("clean Spring, Laravel, Rails, .NET and worker projects produce no finding", async () => {
    for (const project of [
      SPRING_CLEAN,
      LARAVEL_CLEAN,
      RAILS_CLEAN,
      DOTNET_CLEAN,
      ROADRUNNER_CLEAN,
      FRANKENPHP_CLEAN,
      SWOOLE_CLEAN,
      OCTANE_CLEAN,
    ]) {
      const result = await runStackAudit({ registry, detection: detectionInput(project), files: project })
      expect(result.findings).toEqual([])
    }
  })

  test(".NET: a LINQ-to-Objects loop is not an EF round trip", async () => {
    const files = [
      source("src/Api/Api.csproj", DOTNET_CSPROJ),
      source(
        "src/Api/Services/OrderReport.cs",
        [
          "public List<Item> Build(List<Order> orders)",
          "{",
          "    var result = new List<Item>();",
          "    foreach (var order in orders)",
          "    {",
          "        result.AddRange(order.Items.Where(i => i.Active).ToList());",
          "    }",
          "    return result;",
          "}",
          "",
        ].join("\n"),
      ),
      source(
        "src/Api/Services/PaymentReader.cs",
        [
          "public PaymentResult Read(PaymentResponse response)",
          "{",
          "    return response.Result;",
          "}",
          "",
        ].join("\n"),
      ),
    ]
    const result = await runStackAudit({ registry, detection: detectionInput(files), files })
    expect(result.findings).toEqual([])
  })

  test("Ktor has no pack and is reported unchecked, never clean", async () => {
    const files = [
      source("build.gradle.kts", 'dependencies {\n  implementation("io.ktor:ktor-server-core-jvm:3.0.0")\n}\n'),
      source("src/main/kotlin/Application.kt", "fun main() {}\n"),
    ]
    const result = await runStackAudit({ registry, detection: detectionInput(files), files })
    const row = result.coverage.find((entry) => entry.id === "ktor")
    expect(row?.status).toBe("unchecked")
    expect(row?.reason).toContain("ktor")
    expect(result.findings).toEqual([])
  })

  test("a framework with no pack stays unchecked instead of clean", async () => {
    const result = await runStackAudit({
      registry,
      detection: detectionInput(SYMFONY_PROJECT),
      files: SYMFONY_PROJECT,
    })
    const row = result.coverage.find((entry) => entry.id === "symfony")
    expect(row?.status).toBe("unchecked")
    expect(row?.reason).toContain("symfony")
    expect(result.findings).toEqual([])
  })
})

describe("pack fixtures, catalogue parity and the prompt budget", () => {
  test("every new pack's rule fires on its bad fixture and stays silent on its good one", () => {
    for (const pack of NEW_PACKS) {
      expect(pack.rules.length).toBeGreaterThan(0)
      for (const rule of pack.rules) {
        expect(rule.match({ path: rule.examples.path, source: rule.examples.bad }).length).toBeGreaterThan(0)
        expect(rule.match({ path: rule.examples.path, source: rule.examples.good })).toEqual([])
      }
    }
  })

  test("each new pack is implemented in the catalogue and loadable by the registry", async () => {
    for (const pack of NEW_PACKS) {
      const entry = stackCatalogEntry(pack.id)
      expect(entry?.implemented).toBe(true)
      expect(registry.has(pack.id)).toBe(true)
      const loaded = await registry.load(pack.id)
      expect(loaded?.id).toBe(pack.id)
      expect(loaded?.rules.length).toBe(entry?.rules.length)
    }
  })

  test("the semantic recipe of every new pack stays inside the prompt budget", () => {
    for (const pack of NEW_PACKS) {
      expect(promptChars(pack)).toBeLessThanOrEqual(STACK_PROMPT_CHAR_BUDGET)
    }
  })

  test("the report has a stack section with the finding and its evidence", async () => {
    const result = await runStackAudit({ registry, detection: detectionInput(SPRING_BAD), files: SPRING_BAD })
    const text = renderStackSection(result.coverage).join("\n")
    expect(text).toContain("## Stack packs")
    expect(text).toContain("`spring-boot`")
    expect(text).toContain("checked")
    expect(text).toContain("### Framework rule evidence")
    expect(text).toContain("stack/spring-boot/jpa-n-plus-one")
    expect(text).toContain("findByOrderId")
    expect(text).toContain("pom.xml declares spring-boot-starter-web")
    expect(renderStackSummary(result.coverage)).toContain("finding(s)")
  })

  test("scanStack reports the registry id and the file-level evidence", () => {
    const findings = scanStack(RAILS_PACK, [
      source(
        "app/controllers/posts_controller.rb",
        ["def index", "  Post.all.each do |post|", "    post.comments.count", "  end", "end", ""].join("\n"),
      ),
    ])
    expect(findings.map((finding) => finding.ruleId)).toEqual([stackRuleId("rails", "n-plus-one")])
    expect(findings[0]?.language).toBe("ruby")
    expect(findings[0]?.evidence[0]).toContain("post.comments.count")
  })
})
