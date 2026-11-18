import {
  test,
  expect,
  Effect,
  Layer,
  tmpdir,
  withTestInstance,
  Filesystem,
  path,
  fs,
  Config,
  load,
  listDirs,
  AppFileSystem,
  emptyAccount,
  emptyAuth,
  Env,
  infra,
  InstanceRef,
  noopNpm,
  testFlock,
} from "./support"

test("gets config directories", async () => {
  await using tmp = await tmpdir()
  await withTestInstance({
    directory: tmp.path,
    fn: async (ctx) => {
      const dirs = await listDirs(ctx)
      expect(dirs.length).toBeGreaterThanOrEqual(1)
    },
  })
})

test("does not try to install dependencies in read-only NOCOWBOY_CONFIG_DIR", async () => {
  if (process.platform === "win32") return

  await using tmp = await tmpdir<string>({
    init: async (dir) => {
      const ro = path.join(dir, "readonly")
      await fs.mkdir(ro, { recursive: true })
      await fs.chmod(ro, 0o555)
      return ro
    },
    dispose: async (dir) => {
      const ro = path.join(dir, "readonly")
      await fs.chmod(ro, 0o755).catch(() => {})
      return ro
    },
  })

  const prev = process.env.NOCOWBOY_CONFIG_DIR
  process.env.NOCOWBOY_CONFIG_DIR = tmp.extra

  try {
    await withTestInstance({
      directory: tmp.path,
      fn: async (ctx) => {
        await load(ctx)
      },
    })
  } finally {
    if (prev === undefined) delete process.env.NOCOWBOY_CONFIG_DIR
    else process.env.NOCOWBOY_CONFIG_DIR = prev
  }
})

test("installs dependencies in writable NOCOWBOY_CONFIG_DIR", async () => {
  await using tmp = await tmpdir<string>({
    init: async (dir) => {
      const cfg = path.join(dir, "configdir")
      await fs.mkdir(cfg, { recursive: true })
      return cfg
    },
  })

  const prev = process.env.NOCOWBOY_CONFIG_DIR
  process.env.NOCOWBOY_CONFIG_DIR = tmp.extra

  const testLayer = Config.layer.pipe(
    Layer.provide(testFlock),
    Layer.provide(AppFileSystem.defaultLayer),
    Layer.provide(Env.defaultLayer),
    Layer.provide(emptyAuth),
    Layer.provide(emptyAccount),
    Layer.provideMerge(infra),
    Layer.provide(noopNpm),
  )

  try {
    await withTestInstance({
      directory: tmp.path,
      fn: async (ctx) => {
        await Effect.runPromise(
          Config.Service.use((svc) => svc.get().pipe(Effect.provideService(InstanceRef, ctx))).pipe(
            Effect.scoped,
            Effect.provide(testLayer),
          ),
        )
        await Effect.runPromise(
          Config.Service.use((svc) => svc.waitForDependencies().pipe(Effect.provideService(InstanceRef, ctx))).pipe(
            Effect.scoped,
            Effect.provide(testLayer),
          ),
        )
      },
    })

    // TODO: this is a hack to wait for backgruounded gitignore
    await new Promise((resolve) => setTimeout(resolve, 1000))

    expect(await Filesystem.exists(path.join(tmp.extra, ".gitignore"))).toBe(true)
    expect(await Filesystem.readText(path.join(tmp.extra, ".gitignore"))).toContain("package-lock.json")
  } finally {
    if (prev === undefined) delete process.env.NOCOWBOY_CONFIG_DIR
    else process.env.NOCOWBOY_CONFIG_DIR = prev
  }
})

// Note: deduplication and serialization of npm installs is now handled by the
// core Npm.Service (via EffectFlock). Those behaviors are tested in the core
// package's npm tests, not here.
