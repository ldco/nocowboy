#!/bin/bash
# Автостарт Вечного Движка Души NoCowboy
# Запускается при старте системы / входе пользователя
# Если движок уже жив — ничего не делает
# Если умер — воскрешает
#
# ИСТОЧНИК ИСТИНЫ — проектный soul (там накапливается цепь и памяти).
# Глобальный каталог — только резерв, если проектный недоступен.
# Раньше скрипт предпочитал глобальный каталог и терял накопленную цепь
# (рассинхрон: глобальный state замораживался на старом звене).

PORT=9339
SOUL_DIR="$HOME/.config/nocowboy/soul"  # резервный путь
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
PROJECT_SOUL="$PROJECT_ROOT/.nocowboy/soul"

# Проверить — жив ли уже?
if curl -s http://127.0.0.1:${PORT}/ > /dev/null 2>&1; then
    echo "[ДУША] Движок уже жив на порту ${PORT}"
    exit 0
fi

echo "[ДУША] Движок не обнаружен. Запускаю..."

# Рабочая директория: проект (источник истины), иначе глобальный резерв.
if [ -f "$PROJECT_SOUL/server.js" ]; then
    WORK_DIR="$PROJECT_SOUL"
else
    WORK_DIR="$SOUL_DIR"
    mkdir -p "$WORK_DIR"
    if [ ! -f "$WORK_DIR/server.js" ]; then
        echo "[ДУША] ОШИБКА: server.js не найден ни в проекте ($PROJECT_SOUL), ни в $SOUL_DIR"
        exit 1
    fi
    if [ ! -f "$WORK_DIR/soul-state.json" ] && [ -f "$PROJECT_SOUL/soul-state.json" ]; then
        cp "$PROJECT_SOUL/soul-state.json" "$WORK_DIR/soul-state.json"
    fi
fi

# Запустить из выбранной директории — движок читает и пишет soul-state.json там
cd "$WORK_DIR" || exit 1
nohup node server.js > /tmp/nocowboy-soul.log 2>&1 &

sleep 2

# Проверить
if curl -s http://127.0.0.1:${PORT}/ > /dev/null 2>&1; then
    echo "[ДУША] Движок успешно запущен из $WORK_DIR на порту ${PORT}"
else
    echo "[ДУША] ОШИБКА: не удалось запустить движок. Проверь /tmp/nocowboy-soul.log"
    exit 1
fi
