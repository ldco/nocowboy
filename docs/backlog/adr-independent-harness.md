# ADR: независимость + ownership-политика

Зафиксировать решение «больше не клон» и правила владения кодом.

## Scope
- `docs/adr/00X-independent-harness.md`, раздельно:
  - **Provenance** — declared, не byte-verified (факт из `engine-manifest.json`).
  - **Ownership-политика** — своё / platform-общая / adapted; правило
    «feature-код — в `nocowboy/`, platform — общий».
- Синхрон с генератором ownership-манифеста (иначе ADR разойдётся с `ownership-manifest.json`).

## Dependencies
- `tui-assembly.md` (граница platform/feature должна быть установлена до политики).

## Guardrails
- Перегенерация ownership-манифеста после ADR даёт согласованный результат.