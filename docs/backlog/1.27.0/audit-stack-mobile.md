# Audit stack mobile

> Релиз v1.27.0. Mobile — это отдельный класс артефактов: Capacitor, Flutter, React Native.

## Контекст

PuppetMaster4 — PWA-first, но `capacitor.config.ts` уже описывает opt-in native shell (appId `shop.puppetmaster.app`,
webDir `build/client`, `server.androidScheme: "https"`, `android.allowMixedContent: false`; CLI/платформы не установлены,
сборка — документированный шаг). Flutter и React Native — часть нашего дефолтного списка стеков. Общие web-правила
их не покрывают: тут другие permissions, storage, deep links, push, подпись, сторы.

## Что проверяем

- **Capacitor:** `capacitor.config.ts` (appId/name/webDir), `server.androidScheme: https` (иначе ломаются
  `__Host-` cookies и service worker), `allowMixedContent: false`, plugin permissions (camera/location/push/files),
  deep links, secure storage (Keychain/Keystore), bridge/CSP, offline, app lifecycle, store signing, build reproducibility
  (CLI + platform), update strategy. Web-часть — SvelteKit-профиль.
- **Flutter (Dart):** null safety, widget tree/state, platform channels, permissions, secure storage, deep links, push,
  offline, performance (jank), a11y, l10n, release signing, flavors, size.
- **React Native (TS/JS):** navigation/state, native modules/TurboModules, permissions, secure storage, deep links, push,
  offline, performance (JS thread, Hermes), a11y, l10n, release signing, OTA/Expo, size.
- **Общее mobile:** store privacy manifest/data safety, 152-ФЗ (ПДн на устройстве), consent, analytics, crash reporting,
  PII, подпись обновлений, минимальные permissions.

## Как проверяем

- Детерминированно: config, permissions, signing, manifest, deps.
- Semantic: bridge/IPC, offline/lifecycle, deep links, secure storage, privacy/data flow.
- Вручную: store review, нативная сборка/подпись — attestation; без артефакта — unchecked.

## Точки кода

- новый `packages/opencode/src/nocowboy/audit/stacks/mobile/*`
- `audit/rules/*`, `audit/semantic/*`, `precision/corpus/mobile/`

## AC

- Capacitor, Flutter, React Native детектируются; есть bad/good кейсы.
- Ловятся: Capacitor `androidScheme` не https, mixed content, лишние permissions; Flutter/RN permissions/secure storage/
  deep links/подпись.
- Clean-кейсы без FP; нативная сборка без артефакта — unchecked, не clean.
- Отчёт: mobile-секция с evidence.

**Priority:** P1

**Version при импорте:** v1.27.0
