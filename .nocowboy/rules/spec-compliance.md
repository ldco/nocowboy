# Spec Compliance — Verify Axis 2

При завершении задачи (`nutausik_task_done`), перед фиксацией результата:

## 1. Прочитай acceptance criteria задачи

```
nutausik_task_show(slug)
```

## 2. Оцени spec-compliance

Сравни acceptance criteria с тем что реально сделано (git diff, test output):

| Уровень | Описание | Score |
|---------|----------|-------|
| ✅ Full | Все AC выполнены, код проходит тесты | 1.0 |
| ⚠️ Partial | Часть AC выполнена, часть нет | 0.5 |
| ❌ None | AC не выполнены или задача не реализована | 0.0 |
| N/A | AC не указаны или неформальные | skip |

## 3. Запиши spec_compliance score

```
score-engine_score_compute({
  dimensions: {
    ncp_compliance: <value>,
    constitution: <value>,
    contract_integrity: <value>,
    test_coverage: <value>,
    security_posture: <value>,
    spec_compliance: <your_value>  // ← добавить
  }
})
```

## 4. Если spec_compliance < 1.0

- Не вызывай `nutausik_task_done` с `ac_verified: true`
- Исправь то что не соответствует AC
- Перепроверь

Spec compliance — это не gates (линтер, тайпчек). Это проверка: «код решает задачу?».
Gates проверяют качество кода. Spec проверяет правильность задачи.
