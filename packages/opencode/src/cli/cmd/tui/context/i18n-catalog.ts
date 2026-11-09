// Provides Russian translations for TUI labels, sidebar, dialogs, errors.
// Uses `lang` from config to select language.

import { Config } from "@/config/config"
import { Effect, Context, Layer } from "effect"

export namespace I18n {
  export type Key =
    | "sidebar.sessions"
    | "sidebar.settings"
    | "sidebar.newSession"
    | "sidebar.search"
    | "sidebar.today"
    | "sidebar.yesterday"
    | "sidebar.earlier"
    | "sidebar.pinned"
    | "sidebar.info"
    | "sidebar.history"
    | "sidebar.templates"
    | "sidebar.roadmap"
    | "sidebar.activity"
    | "sidebar.problems"
    | "sidebar.tabHint"
    | "problems.working"
    | "problems.waiting"
    | "problems.stalled"
    | "problems.loop"
    | "problems.zombie"
    | "problems.nudge"
    | "problems.handoff"
    | "problems.empty"
    | "problems.nudgeMessage"
    | "problems.nudgeSent"
    | "problems.nudgeFailed"
    | "problems.handoffSummary"
    | "problems.handoffSaved"
    | "problems.handoffFailed"
    | "screen.chat"
    | "screen.api"
    | "screen.git"
    | "screen.db"
    | "screen.files"
    | "screen.edit"
    | "screen.placeholder"
    | "external.missing"
    | "external.install"
    | "external.afterInstall"
    | "external.failed"
    | "external.terminated"
    | "external.restart"
    | "external.detachHint"
    | "files.changed"
    | "files.project"
    | "files.empty"
    | "files.parent"
    | "editor.title"
    | "editor.noFile"
    | "editor.loading"
    | "editor.fileNotFound"
    | "editor.binaryFile"
    | "editor.backToChat"
    | "editor.lines"
    | "editor.truncated"
    | "editor.view"
    | "editor.diff"
    | "editor.edit"
    | "editor.save"
    | "editor.saved"
    | "editor.saveFailed"
    | "editor.dirty"
    | "editor.diffUnavailable"
    | "activity.empty"
    | "activity.running"
    | "activity.stop"
    | "activity.restart"
    | "activity.stopTurn"
    | "activity.systemIdle"
    | "activity.systemWorking"
    | "activity.systemAuditing"
    | "activity.systemBackground"
    | "activity.systemUnresponsive"
    | "activity.stopping"
    | "activity.stopDone"
    | "activity.restartDone"
    | "activity.stopProcessFailed"
    | "activity.restartProcessFailed"
    | "activity.stopTurnFailed"
    | "tool.commit.title"
    | "tool.commit.running"
    | "tool.commit.done"
    | "tool.commit.failed"
    | "tool.collapse"
    | "tool.expand"
    | "tool.moreLines"
    | "settings.field.feedbackVerbosity"
    | "settings.field.feedbackVerbosityDesc"
    | "agents.title"
    | "agents.main"
    | "agents.subagent"
    | "roadmap.title"
    | "roadmap.inProgress"
    | "roadmap.inReview"
    | "roadmap.merged"
    | "roadmap.queued"
    | "roadmap.noActive"
    | "roadmap.archivedSection"
    | "roadmap.completed"
    | "roadmap.doneAction"
    | "roadmap.hideAction"
    | "roadmap.blocked"
    | "roadmap.showHidden"
    | "roadmap.markDoneTitle"
    | "roadmap.markDoneMessage"
    | "roadmap.markedDone"
    | "roadmap.markFailed"
    | "roadmap.sentMerged"
    | "roadmap.empty"
    | "roadmap.unavailable"
    | "roadmap.unknown"
    | "roadmap.unknownHint"
    | "roadmap.mismatch"
    | "roadmap.auditWaiting"
    | "roadmap.auditAutoRun"
    | "roadmap.auditAutoNextRun"
    | "roadmap.auditLastFailed"
    | "roadmap.auditPassed"
    | "roadmap.auditFailed"
    | "roadmap.auditBlockedByRunning"
    | "roadmap.ticketStatus"
    | "roadmap.ticketAgent"
    | "roadmap.ticketCreated"
    | "roadmap.ticketChanged"
    | "roadmap.ticketLoading"
    | "roadmap.ticketNotFound"
    | "roadmap.ticketEmpty"
    | "roadmap.ticketCreate"
    | "roadmap.ticketEditEmpty"
    | "roadmap.ticketCreatedToast"
    | "roadmap.ticketCreateFailed"
    | "roadmap.ticketEditFailed"
    | "roadmap.ticketNoEditor"
    | "roadmap.ticketExpectedPath"
    | "roadmap.ticketInvalidID"
    | "roadmap.ticketUnknownStatus"
    | "roadmap.ticketArchived"
    | "roadmap.ticketReadFailed"
    | "sessions.allWorktrees"
    | "sessions.currentWorktree"
    | "dialog.ok"
    | "dialog.cancel"
    | "dialog.close"
    | "dialog.save"
    | "dialog.confirm"
    | "dialog.discard"
    | "settings.title"
    | "settings.language"
    | "settings.languagePinned"
    | "settings.model"
    | "settings.theme"
    | "settings.provider"
    | "settings.instructions"
    | "settings.about"
    | "settings.restart"
    | "settings.section.providers"
    | "settings.section.model"
    | "settings.section.agent"
    | "settings.section.permissions"
    | "settings.section.compaction"
    | "settings.section.tools"
    | "settings.defaultModel"
    | "settings.defaultModelDesc"
    | "settings.smallModel"
    | "settings.smallModelDesc"
    | "settings.defaultAgent"
    | "settings.defaultAgentDesc"
    | "settings.agentModel"
    | "settings.agentModelDesc"
    | "settings.inheritDefault"
    | "settings.inheritValue"
    | "settings.automaticFirst"
    | "settings.automaticSmall"
    | "settings.notSet"
    | "settings.connectProvider"
    | "settings.addMcp"
    | "settings.configuredLocked"
    | "settings.enterSave"
    | "settings.escapeCancel"
    | "settings.saveFailed"
    | "settings.saved"
    | "settings.effectiveModel"
    | "settings.sourceGlobal"
    | "settings.sourceProject"
    | "settings.sourceDefault"
    | "settings.selectValue"
    | "settings.providersHint"
    | "settings.providerConnected"
    | "settings.providerNotConnected"
    | "settings.permission.bash"
    | "settings.permission.bashDesc"
    | "settings.permission.edit"
    | "settings.permission.editDesc"
    | "settings.permission.webfetch"
    | "settings.permission.webfetchDesc"
    | "settings.permission.websearch"
    | "settings.permission.websearchDesc"
    | "settings.permission.task"
    | "settings.permission.taskDesc"
    | "settings.permission.external_directory"
    | "settings.permission.external_directoryDesc"
    | "settings.permission.allowDesc"
    | "settings.permission.askDesc"
    | "settings.permission.denyDesc"
    | "settings.permission.defaultDesc"
    | "settings.field.compactionAuto"
    | "settings.field.compactionAutoDesc"
    | "settings.field.compactionPrune"
    | "settings.field.compactionPruneDesc"
    | "settings.field.compactionThreshold"
    | "settings.field.compactionThresholdDesc"
    | "settings.field.contextProfile"
    | "settings.field.contextProfileDesc"
    | "settings.field.maxCost"
    | "settings.field.maxCostDesc"
    | "settings.field.maxTokens"
    | "settings.field.maxTokensDesc"
    | "settings.field.webfetch"
    | "settings.field.webfetchDesc"
    | "settings.field.websearch"
    | "settings.field.websearchDesc"
    | "settings.field.lsp"
    | "settings.field.lspDesc"
    | "settings.field.worktreeTimeout"
    | "settings.field.worktreeTimeoutDesc"
    | "settings.field.worktreeStall"
    | "settings.field.worktreeStallDesc"
    | "tool.worktree.merge"
    | "tool.worktree.running"
    | "tool.worktree.cancelled"
    | "tool.worktree.timeout"
    | "tool.worktree.stall"
    | "tool.worktree.conflict"
    | "tool.worktree.elapsed"
    | "tool.worktree.hint.cancel"
    | "tool.worktree.hint.retry"
    | "tool.worktree.hint.log"
    | "tool.worktree.done"
    | "tool.worktree.failed"
    | "settings.field.indexing"
    | "settings.field.indexingDesc"
    | "indexing.disabled"
    | "indexing.qdrantWarning"
    | "indexing.errorTitle"
    | "settings.field.mcp"
    | "settings.field.mcpDesc"
    | "error.generic"
    | "error.timeout"
    | "error.notFound"
    | "error.permissionDenied"
    | "status.ready"
    | "status.thinking"
    | "status.writing"
    | "status.agentWorking"
    | "status.agentsWorking"
    | "status.error"
    | "status.toolCall"
    | "session.empty"
    | "session.agent"
    | "session.context"
    | "search.placeholder"
    | "search.noResults"
    | "settings.providers"
    | "settings.codeIndexing"
    | "settings.agentModels"
    | "settings.agentModelsCta"
    | "settings.lsp"
    | "settings.mcpServers"
    | "status.enabled"
    | "status.disabled"
    | "status.unknown"
    | "permission.title"
    | "permission.allow"
    | "permission.allowAlways"
    | "permission.reject"
    | "permission.configAlways"
    | "skills.title"
    | "skills.search"
    | "mcp.title"
    | "themes.title"
    | "agent.select"
    | "model.select"
    | "model.agentTitle"
    | "model.agentNotConfigured"
    | "model.agentAssignHint"
    | "model.agentAssignFailed"
    | "model.agentAssigned"
    | "model.writesTo"
    | "variant.select"
    | "provider.connect"
    | "provider.authMethod"
    | "provider.apiKey"
    | "provider.authCode"
    | "session.rename"
    | "network.stop"
    | "network.resume"
    | "network.stopShort"
    | "footer.getStarted"
    | "footer.permissionOne"
    | "footer.permissionMany"
    | "export.filename"
    | "dialog.selectItem"
    | "dialog.confirmHint"
    | "help.actions"
    | "console.switchOrg"
    | "workspace.warp"
    | "workspace.existing"
    | "plugins.title"
    | "plugins.install"
    | "tag.autocomplete"
    | "dialog.messageActions"
    | "dialog.forkSession"
    | "dialog.subagentActions"
    | "dialog.stash"
    | "question.ownAnswer"
    | "timeline.filterFilename"
    | "palette.title"
    | "export.filenameLabel"
    | "export.includeThinking"
    | "export.includeToolDetails"
    | "export.includeAssistantMeta"
    | "export.openWithoutSaving"
    | "export.hintPress"
    | "export.hintToToggle"
    | "export.hintToConfirm"
    | "export.hintConfirmReturn"
    | "export.hintConfirmTab"
    | "plugins.badgeBuiltIn"
    | "plugins.badgeBuiltInLong"
    | "plugins.toggleScope"
    | "plugins.installing"
    | "plugins.nameRequired"
    | "plugins.registryHint"
    | "plugins.noTuiTarget"
    | "plugins.installedShort"
    | "plugins.loadedShort"
    | "plugins.updateFailedShort"
    | "plugins.loadFailed"
    | "plugins.internal"
    | "plugins.external"
    | "whichKey.unknown"
    | "session2.back"
    | "session2.clickExpand"
    | "session2.clickCollapse"
    | "session2.switchedAgent"
    | "session2.switchedModel"
    | "session2.thinking"
    | "session2.writingCommand"
    | "session2.messages"
    | "session2.noMessages"
    | "session2.promptRegions"
    | "session2.promptRegionsDetail"
    | "session2.unknownType"
    | "session2.assistantContent"
    | "common.copied"
    | "provider.invalidCode"
    | "network.disconnected"
    | "network.reconnected"
    | "status.disabledInConfig"
    | "sidebar.noSessions"
    | "sidebar.noCommands"
    | "sidebar.noActiveSession"
    | "sidebar.gettingStarted"
    | "sidebar.connectProvider"
    | "autocomplete.noMatches"
    | "whichKey.noBindings"
    | "mcp.needsAuth"
    | "sidebar.todo"
    | "sidebar.modifiedFiles"
    | "sidebar.changedFilesSummary"
    | "sidebar.context"
    | "mcp.connected"
    | "mcp.disabled"
    | "mcp.needsClientId"
    | "home.welcome"
    | "chat.inputPlaceholder"
    | "sidebar.usage"
    | "sidebar.backgroundProcesses"
    | "sidebar.mcp"
    | "sidebar.lsp"
    | "sidebar.usage.input"
    | "sidebar.usage.output"
    | "sidebar.usage.cached"
    | "sidebar.usage.terminalBench"
    | "sidebar.usage.completion"
    | "sidebar.usage.costPerAttempt"
    | "sidebar.share"
    | "common.loading"
    | "common.notSet"
    | "common.automatic"
    | "common.inherit"
    | "common.edit"
    | "common.save"
    | "common.cancel"
    | "common.close"
    | "common.search"
    | "common.configured"
    | "common.on"
    | "common.off"
    | "common.default"
    | "common.current"
    | "common.none"
    | "common.allow"
    | "common.ask"
    | "common.deny"
    | "common.connect"
    | "common.provider"
    | "common.model"
    | "common.agent"
    | "common.context"
    | "common.price"
    | "common.failed"
    | "common.copiedClipboard"
    | "model.selectDefault"
    | "model.selectSmall"
    | "model.selectForAgent"
    | "model.noProviders"
    | "model.noProvidersDesc"
    | "model.noModels"
    | "model.inheritDefaultOption"
    | "model.inheritDefaultOptionDesc"
    | "model.automaticOption"
    | "model.automaticOptionDesc"
    | "model.idLabel"
    | "model.contextLabel"
    | "model.costLabel"
    | "model.connectProvider"
    | "model.current"
    | "model.invalidFormat"
    | "model.notValid"
    | "model.favoriteRequired"
    | "agent.selectDefault"
    | "agent.automaticOption"
    | "agent.automaticOptionDesc"
    | "agent.modelInherited"
    | "agent.modelCustom"
    | "agent.notFound"
    | "agent.role.auto"
    | "agent.role.worker"
    | "agent.role.planner"
    | "agent.role.architect"
    | "agent.role.reviewer"
    | "agent.role.nocowboy"
    | "agent.role.title"
    | "agent.role.summary"
    | "agent.role.compaction"
    | "sidebar.loading"
    | "network.waiting"
    | "question.confirm"
    | "question.review"
    | "status.paths"
    | "status.noMcp"
    | "status.noFormatters"
    | "status.noPlugins"
    | "status.connected"
    | "error.resetTui"
    | "error.exit"
    | "provider.waitingAuth"
    | "process.notTracked"
    | "process.noOutput"
    | "plugins.packagePlaceholder"
    | "footer.freeModels"
    | "session.noActive"
    | "session.commandFailed"
    | "session.executed"
    | "session.commandError"
    | "session.shareCopied"
    | "session.shareFailed"
    | "session.forkFailed"
    | "dialog.commandInfo.what"
    | "dialog.commandInfo.when"
    | "dialog.commandInfo.arguments"
    | "dialog.commandInfo.source"
    | "dialog.commandInfo.agent"
    | "dialog.commandInfo.model"
    | "commands.hint"
    | "commands.argumentsPlaceholder"
    | "commands.when"
    | "session.shareCopyFailed"
    | "autopilot.sessionFailed"
    | "autopilot.error"
    | "autopilot.pickAgentModel"
    | "autopilot.runStarted"
    | "autopilot.backlogImported"
    | "autopilot.commitFinished"
    | "backlog.importTitle"
    | "backlog.importPlaceholder"
    | "backlog.optionAll"
    | "backlog.optionFiles"
    | "backlog.optionFolder"
    | "autopilot.armed"
    | "autopilot.toggled"
    | "autopilot.autoApproveFailed"
    | "audit.runStarted"
    | "app.openSessionAutopilot"
    | "app.heapSnapshot"
    | "app.updating"
    | "workspace.createFailed"
    | "workspace.warpFailed"
    | "provider.credentialSaved"
    | "console.switchedOrg"
    | "session.notFound"
    | "session.exported"
    | "session.copyFailed"
    | "session.shareConsentTitle"
    | "session.shareConsentBody"
    | "session.compactNoProvider"
    | "session.unshared"
    | "session.unshareFailed"
    | "session.messageCopied"
    | "session.noTextParts"
    | "session.noAssistantMessages"
    | "session.transcriptCopied"
    | "session.transcriptCopyFailed"
    | "session.exportFailed"
    | "session.unknownError"
    | "session.noTextContent"
    | "feedback.disabled"
    | "feedback.noMessages"
    | "dialog.message.revert"
    | "dialog.message.revertDesc"
    | "dialog.message.copy"
    | "dialog.message.copyDesc"
    | "dialog.message.fork"
    | "dialog.message.forkDesc"
    | "footer.providersHook"
    | "permission.patterns"
    | "permission.keepRunning"
    | "error.fatal"
    | "permission.externalDirectory"
    | "search.commandsPlaceholder"
    | "search.genericPlaceholder"
    | "dialog.escHint"
    | "dialog.promptPlaceholder"
    | "session.exitShellMode"
    | "session.backgroundProcess"
    | "question.dismiss"
    | "permission.shellCommand"
    | "permission.startBackgroundProcess"
    | "footer.hintCloseCommandInfo"
    | "sidebar.context.tokens"
    | "sidebar.context.used"
    | "balance.title"
    | "balance.hint"
    | "balance.autoOff"
    | "balance.loading"
    | "balance.notConnected"
    | "balance.unsupported"
    | "balance.updated"
    | "balance.total"
    | "balance.otherCurrency"
    | "balance.spentToday"
    | "balance.spentWeek"
    | "balance.spentMonth"
    | "balance.mostUsed"
    | "balance.projected"
    | "balance.totalSpent"
    | "balance.tierNormal"
    | "balance.tierPeak"
    | "balance.historyBalance"
    | "balance.noStats"
    | "balance.history"
    | "balance.noHistory"
    | "balance.rateLimit"
    | "balance.keyLimit"
    | "balance.freeTier"
    | "balance.granted"
    | "balance.toppedUp"
    | "balance.details"
    | "balance.reload"
    | "balance.settings"
    | "balance.empty"
    | "settings.section.balance"
    | "settings.field.balanceAuto"
    | "settings.field.balanceAutoDesc"
    | "settings.field.balanceMinutes"
    | "settings.field.balanceMinutesDesc"
    | "settings.field.balanceWarning"
    | "settings.field.balanceWarningDesc"
    | "settings.field.balanceError"
    | "settings.field.balanceErrorDesc"
    | "settings.field.balanceHidden"
    | "settings.field.balanceHiddenDesc"
    | "notification.sessionAborted"
    | "notification.modelStopped"
    | "notification.sessionError"
    | "notification.question"
    | "notification.permissionRequired"
    | "notification.done"
    | "status.interrupt"
    | "status.interruptAgain"
    | "status.interruptStopped"
    | "status.interruptFailed"
    | "status.interruptTimeout"
    | "status.againToExit"
    | "status.agents"
    | "status.shell"
    | "status.stallFirstEvent"
    | "status.stallBetweenEvents"
    | "status.stallAborting"
    | "status.system"
    | "status.workspace"
    | "status.workspaceNew"
    | "status.workspaceCreating"
    | "status.retryErrorTitle"
    | "status.retryClickExpand"
    | "status.retryIn"
    | "status.retryAttempt"
    | "status.geminiBusy"
    | "status.subagent"
    | "status.parent"
    | "status.previous"
    | "status.next"
    | "status.of"
    | "status.ok"
    | "status.processing"
    | "status.submit"
    | "status.working"
    | "status.select"
    | "status.toggle"
    | "status.confirm"
    | "status.loading"
    | "status.scope"
    | "status.tabToggle"
    | "status.pageScroll"
    | "status.copy"
    | "status.goHome"
    | "status.queued"
    | "status.force"
    | "status.initializing"
    | "status.redoHint"
    | "status.messagesReverted"
    | "status.active"
    | "status.inactive"
    | "status.unknownRoute"
    | "status.restarting"
    | "status.restart"
    | "status.global"
    | "status.local"
    | "status.command"
    | "status.outputBuffer"
    | "status.back"
    | "status.stop"
    | "status.help"
    | "status.reportIssue"
    | "status.copyIssueUrl"
    | "status.viewSubagents"
    | "status.interrupted"
    | "status.missingData"
    | "status.agentBadge"
    | "status.model"
    | "status.family"
    | "status.released"
    | "status.input"
    | "status.output"
    | "status.cached"
    | "status.avgCost"
    | "status.context"
    | "status.completion"
    | "status.costPerAttempt"
    | "status.reasoning"
    | "status.yes"
    | "status.caps"
    | "status.errorTitle"
    | "status.errorMessage"
    | "process.stopping"
    | "process.restarting"
    | "dialog.enterRun"
    | "dialog.fileDiff"
    | "dialog.commandsHint"
    | "session.shellLabel"
    | "session.shellTitleWithDir"
    | "permission.startBackgroundProcessWithDesc"
    | "session.thinkingPrefix"
    | "session.thoughtPrefix"
    | "session.thoughtFor"
    | "session.thinkingLabel"
    | "suggestion.dismissed"
    | "suggestion.suggesting"
    | "suggestion.suggestedNextStep"
    | "suggestion.accepted"
    | "filePicker.attachTitle"
    | "filePicker.filterPlaceholder"
    | "indexing.defaultValue"
    | "indexing.defaultPlaceholder"
    | "indexing.providerSettings"
    | "session.bgList"
    | "session.bgLogs"
    | "session.bgStatus"
    | "session.bgStop"
    | "session.bgRestart"
    | "session.bgStart"
    | "session.bgRunning"
    | "permission.patternPrefix"
    | "permission.queryPrefix"
    | "session.createFailedMessage"
    | "session.chdirFailed"

  export type Strings = Record<Key, string>

  const ru: Strings = {
    "sidebar.sessions": "Сессии",
    "sidebar.settings": "Настройки",
    "sidebar.newSession": "Новая сессия",
    "sidebar.search": "Поиск",
    "sidebar.today": "Сегодня",
    "sidebar.yesterday": "Вчера",
    "sidebar.earlier": "Ранее",
    "sidebar.pinned": "Закреплённые",
    "sidebar.info": "Инфо",
    "sidebar.history": "История",
    "sidebar.templates": "Шаблоны",
    "sidebar.roadmap": "Роадмап",
    "sidebar.activity": "Активность",
    "sidebar.problems": "Проблемы",
    "sidebar.tabHint": "{name} · alt+←/→",
    "problems.working": "Работают",
    "problems.waiting": "Ожидают",
    "problems.stalled": "Застой",
    "problems.loop": "Цикл",
    "problems.zombie": "Мёртвые",
    "problems.nudge": "пинок",
    "problems.handoff": "передача",
    "problems.empty": "Нет проблем",
    "problems.nudgeMessage": "Продолжай работу: агент {agent} давно не двигает задачу. Проверь текущий шаг и сделай следующий.",
    "problems.nudgeSent": "Пинок отправлен агенту {agent}",
    "problems.nudgeFailed": "Не удалось отправить пинок",
    "problems.handoffSummary": "Передача контекста агента {agent} из-за прогресс-застоя",
    "problems.handoffSaved": "Передача сохранена для {agent}",
    "problems.handoffFailed": "Не удалось сохранить передачу",
    "screen.chat": "Чат",
    "screen.api": "API",
    "screen.git": "Git",
    "screen.db": "БД",
    "screen.files": "Файлы",
    "screen.edit": "Редактор",
    "screen.placeholder": "{name} — раздел в разработке",
    "external.missing": "не установлен",
    "external.install": "Установите:",
    "external.afterInstall": "После установки переключитесь на другую вкладку и обратно.",
    "external.failed": "Ошибка запуска",
    "external.terminated": "процесс завершён",
    "external.restart": "Enter — запустить снова",
    "external.detachHint": "Ctrl+\\ — к вкладкам",
    "files.changed": "Изменённые файлы",
    "files.project": "Проект",
    "files.empty": "Нет изменённых файлов",
    "files.parent": "Наверх",
    "editor.title": "Редактор",
    "editor.noFile": "Нет открытых файлов",
    "editor.loading": "Загрузка файла…",
    "editor.fileNotFound": "Файл не найден",
    "editor.binaryFile": "Двоичный файл — предпросмотр недоступен",
    "editor.backToChat": "Чат",
    "editor.lines": "{count} строк",
    "editor.truncated": "Показаны первые {count} строк",
    "editor.view": "Смотреть",
    "editor.diff": "Диф",
    "editor.edit": "Редактировать",
    "editor.save": "Сохранить",
    "editor.saved": "Файл сохранён",
    "editor.saveFailed": "Не удалось сохранить файл",
    "editor.dirty": "● не сохранено",
    "editor.diffUnavailable": "Для файла нет изменений",
    "activity.empty": "Операций пока нет.",
    "activity.running": "Выполняется…",
    "activity.stop": "остановить",
    "activity.restart": "перезапустить",
    "activity.stopTurn": "прервать ход",
    "activity.systemIdle": "СИСТЕМА: свободна",
    "activity.systemWorking": "СИСТЕМА: работает · инструментов: {tools}",
    "activity.systemAuditing": "СИСТЕМА: аудит роадмапа · инструментов: {tools}",
    "activity.systemBackground": "СИСТЕМА: свободна · фоновых процессов: {count}",
    "activity.systemUnresponsive": "СИСТЕМА: не отвечает — нет активности {seconds}с",
    "activity.stopping": "Останавливаю…",
    "activity.stopDone": "Процесс остановлен",
    "activity.restartDone": "Процесс перезапущен",
    "activity.stopProcessFailed": "Не удалось остановить процесс",
    "activity.restartProcessFailed": "Не удалось перезапустить процесс",
    "activity.stopTurnFailed": "Не удалось остановить ход",
    "agents.title": "Агенты",
    "agents.main": "Главный агент",
    "agents.subagent": "Субагент",
    "roadmap.title": "Роадмап",
    "roadmap.inProgress": "В работе",
    "roadmap.inReview": "На проверке",
    "roadmap.merged": "Смержено",
    "roadmap.queued": "В очереди",
    "roadmap.noActive": "Активных задач нет",
    "roadmap.archivedSection": "В архиве — заброшено/удалено",
    "roadmap.completed": "Завершено",
    "roadmap.doneAction": "готово",
    "roadmap.hideAction": "скрыть",
    "roadmap.blocked": "Заблокировано",
    "roadmap.showHidden": "Показать скрытые ({count})",
    "roadmap.markDoneTitle": "Отметить готовым",
    "roadmap.markDoneMessage":
      "Отметить «{id}» готовым? Статус станет merged только при записанном артефакте merge-аудита (код уже в транке, ждёт аудит #2); без него запись отклоняется.",
    "roadmap.markedDone": "«{id}» отмечен готовым",
    "roadmap.markFailed": "Не удалось отметить «{id}» готовым",
    "roadmap.sentMerged": "«{id}» смержен; завершится после аудита #2",
    "roadmap.empty": "В роадмапе нет задач",
    "roadmap.unavailable": "Роадмап недоступен",
    "roadmap.unknown": "Неизвестные",
    "roadmap.unknownHint": "Записи без id, с повторяющимся id или с неизвестным статусом не входят в план и игнорируются прогоном.",
    "roadmap.mismatch": "Счёт роадмапа не сходится: учтено {accounted} из {total}",
    "roadmap.auditWaiting": "Ожидает аудита #2",
    "roadmap.auditAutoRun": "Аудит #2 запустится сам в конце прогона.",
    "roadmap.auditAutoNextRun": "Аудит #2 запустится в начале следующего прогона.",
    "roadmap.auditLastFailed": "Аудит #2: FAIL · {reason}",
    "roadmap.auditPassed": "Аудит #2 пройден",
    "roadmap.auditFailed": "Аудит #2 не пройден",
    "roadmap.auditBlockedByRunning": "Аудит после завершения работ в процессе",
    "roadmap.ticketStatus": "Статус",
    "roadmap.ticketAgent": "Агент",
    "roadmap.ticketCreated": "Создан",
    "roadmap.ticketChanged": "Изменён",
    "roadmap.ticketLoading": "Загрузка…",
    "roadmap.ticketNotFound": "Файл тикета не найден",
    "roadmap.ticketEmpty": "Тикет пуст",
    "roadmap.ticketCreate": "Создать файл",
    "roadmap.ticketEditEmpty": "Редактировать",
    "roadmap.ticketCreatedToast": "Файл тикета создан",
    "roadmap.ticketCreateFailed": "Не удалось создать файл тикета",
    "roadmap.ticketEditFailed": "Не удалось открыть редактор",
    "roadmap.ticketNoEditor": "Редактор не задан (EDITOR/VISUAL)",
    "roadmap.ticketExpectedPath": "Ожидаемый путь: {path}",
    "roadmap.ticketInvalidID": "Некорректный id — файл нельзя создать",
    "roadmap.ticketUnknownStatus": "Неизвестно",
    "roadmap.ticketArchived": "В архиве",
    "roadmap.ticketReadFailed": "Не удалось прочитать файл",
    "sessions.allWorktrees": "Сессии (все worktree)",
    "sessions.currentWorktree": "Сессии (текущий worktree)",
    "dialog.ok": "OK",
    "dialog.cancel": "Отмена",
    "dialog.close": "Закрыть",
    "dialog.save": "Сохранить",
    "dialog.confirm": "Подтвердить",
    "dialog.discard": "Отменить",
    "settings.title": "Настройки",
    "settings.language": "Язык",
    "settings.model": "Модель",
    "settings.theme": "Тема",
    "settings.provider": "Провайдер",
    "settings.instructions": "Инструкции",
    "settings.about": "О программе",
    "settings.restart": "Перезапустить",
    "settings.languagePinned": "Язык закреплён в tui.json",
    "settings.section.providers": "Провайдеры",
    "settings.section.model": "Модели по умолчанию",
    "settings.section.agent": "Агенты",
    "settings.section.permissions": "Разрешения",
    "settings.section.compaction": "Сжатие и бюджет",
    "settings.section.tools": "Инструменты",
    "settings.defaultModel": "Модель по умолчанию",
    "settings.defaultModelDesc": "Используется всеми агентами, у которых не задана своя модель.",
    "settings.smallModel": "Быстрая модель",
    "settings.smallModelDesc": "Для дешёвых задач: заголовки, summary, черновики.",
    "settings.defaultAgent": "Агент по умолчанию",
    "settings.defaultAgentDesc": "Кто начинает новую сессию, если агент не выбран вручную.",
    "settings.agentModel": "{agent} — модель",
    "settings.agentModelDesc": "Своя модель для этого агента. Иначе берётся модель по умолчанию.",
    "settings.inheritDefault": "Наследовать значение по умолчанию",
    "settings.inheritValue": "наследует: {model}",
    "settings.automaticFirst": "автоматически (первая доступная)",
    "settings.automaticSmall": "автоматически (быстрая модель провайдера)",
    "settings.notSet": "не задана",
    "settings.connectProvider": "Подключить провайдера",
    "settings.addMcp": "Добавить MCP-сервер",
    "settings.configuredLocked": "настроено вручную — меняйте в файле конфигурации",
    "settings.enterSave": "Enter — сохранить",
    "settings.escapeCancel": "Esc — отмена",
    "settings.saveFailed": "Не удалось сохранить: {field}",
    "settings.saved": "Сохранено",
    "settings.effectiveModel": "эффективная: {model} (источник: {source})",
    "settings.sourceGlobal": "глобальная",
    "settings.sourceProject": "проект",
    "settings.sourceDefault": "по умолчанию",
    "settings.selectValue": "Выберите значение",
    "settings.providersHint": "Модели доступны только у подключённых провайдеров.",
    "settings.providerConnected": "Подключён",
    "settings.providerNotConnected": "Не подключён",
    "settings.permission.bash": "Команды оболочки",
    "settings.permission.bashDesc": "Запуск bash-команд и их аргументов.",
    "settings.permission.edit": "Изменение файлов",
    "settings.permission.editDesc": "Правка, создание и удаление файлов проекта.",
    "settings.permission.webfetch": "Загрузка из веба",
    "settings.permission.webfetchDesc": "Скачивание страниц и файлов по URL.",
    "settings.permission.websearch": "Поиск в вебе",
    "settings.permission.websearchDesc": "Поиск информации в интернете.",
    "settings.permission.task": "Запуск субагентов",
    "settings.permission.taskDesc": "Поручение работы дочерним агентам.",
    "settings.permission.external_directory": "Внешние каталоги",
    "settings.permission.external_directoryDesc": "Доступ к файлам вне рабочего каталога.",
    "settings.permission.allowDesc": "Разрешено без вопросов.",
    "settings.permission.askDesc": "Спрашивать подтверждение.",
    "settings.permission.denyDesc": "Запрещено всегда.",
    "settings.permission.defaultDesc": "Как в глобальных правилах.",
    "settings.field.compactionAuto": "Автосжатие",
    "settings.field.compactionAutoDesc": "Сжимать контекст, когда он заполняется.",
    "settings.field.compactionPrune": "Удалять старый вывод инструментов",
    "settings.field.compactionPruneDesc": "Отбрасывать устаревшие результаты инструментов.",
    "settings.field.compactionThreshold": "Порог сжатия, %",
    "settings.field.compactionThresholdDesc": "Процент окна модели, после которого запускается сжатие.",
    "settings.field.contextProfile": "Профиль контекста",
    "settings.field.contextProfileDesc": "Сколько окна модели разрешено занимать задаче.",
    "settings.field.maxCost": "Лимит стоимости, USD",
    "settings.field.maxCostDesc": "Максимальная стоимость одной сессии.",
    "settings.field.maxTokens": "Лимит токенов",
    "settings.field.maxTokensDesc": "Максимальное число токенов за сессию.",
    "settings.field.webfetch": "Загрузка из веба",
    "settings.field.webfetchDesc": "Разрешить инструмент загрузки страниц.",
    "settings.field.websearch": "Поиск в вебе",
    "settings.field.websearchDesc": "Разрешить инструмент веб-поиска.",
    "settings.field.lsp": "LSP",
    "settings.field.lspDesc": "Подсказки, диагностика и переходы от языковых серверов.",
    "settings.field.worktreeTimeout": "Таймаут операции worktree (мс)",
    "settings.field.worktreeTimeoutDesc": "Через сколько миллисекунд зависшая git-команда будет убита. По умолчанию 120000 (2 минуты).",
    "settings.field.worktreeStall": "Порог «нет вывода» (мс)",
    "settings.field.worktreeStallDesc": "Через сколько миллисекунд без вывода показать предупреждение о зависании. По умолчанию 60000 (1 минута).",
    "settings.field.feedbackVerbosity": "Подробность вывода операций",
    "settings.field.feedbackVerbosityDesc": "Минимум: только начало и конец. Нормально: ключевые шаги и последние строки. Подробно: весь вывод.",
    "tool.worktree.merge": "Слияние worktree",
    "tool.worktree.running": "Выполняется…",
    "tool.worktree.cancelled": "Операция отменена пользователем",
    "tool.worktree.timeout": "Таймаут операции",
    "tool.worktree.stall": "Нет вывода — команда ещё выполняется",
    "tool.worktree.conflict": "Конфликт слияния",
    "tool.worktree.elapsed": "прошло {seconds}с",
    "tool.worktree.hint.cancel": "Esc — отменить и сохранить worktree",
    "tool.worktree.hint.retry": "Можно повторить операцию",
    "tool.worktree.hint.log": "Журнал: {path}",
    "tool.worktree.done": "Завершено",
    "tool.worktree.failed": "Ошибка",
    "tool.commit.title": "Коммит",
    "tool.commit.running": "Коммит: выполняется…",
    "tool.commit.done": "Коммит завершён",
    "tool.commit.failed": "Коммит не выполнен",
    "tool.collapse": "свернуть",
    "tool.expand": "развернуть",
    "tool.moreLines": "ещё строк: {count}",
    "settings.field.indexing": "Индексация кода",
    "settings.field.indexingDesc": "Семантический поиск по проекту. Требует больше памяти.",
    "indexing.disabled": "Индексация выключена.",
    "indexing.qdrantWarning": "Предупреждение совместимости Qdrant",
    "indexing.errorTitle": "Ошибка индексации кода",
    "settings.field.mcp": "MCP · {server}",
    "settings.field.mcpDesc": "Подключение MCP-сервера {server}.",
    "error.generic": "Произошла ошибка",
    "error.timeout": "Время ожидания истекло",
    "error.notFound": "Не найдено",
    "error.permissionDenied": "Доступ запрещён",
    "status.ready": "Готов",
    "status.thinking": "Думаю…",
    "status.writing": "Пишу…",
    "status.agentWorking": "Агент работает…",
    "status.agentsWorking": "Работают агенты…",
    "status.error": "Ошибка",
    "status.toolCall": "Вызов инструмента",
    "session.empty": "Нет активных сессий",
    "session.agent": "Агент",
    "session.context": "Контекст",
    "search.placeholder": "Поиск сессий…",
    "search.noResults": "Ничего не найдено",
    "settings.providers": "Провайдеры",
    "settings.codeIndexing": "Индексация кода",
    "settings.agentModels": "Модели агентов",
    "settings.agentModelsCta": "Назначить модель агенту →",
    "settings.lsp": "LSP",
    "settings.mcpServers": "MCP-серверы",
    "status.enabled": "Включено",
    "status.disabled": "Выключено",
    "status.unknown": "Неизвестно",
    "permission.title": "Требуется подтверждение",
    "permission.allow": "Разрешить",
    "permission.allowAlways": "Разрешить всегда",
    "permission.reject": "Отклонить",
    "permission.configAlways": "Правки конфигов всегда требуют подтверждения",
    "skills.title": "Навыки",
    "skills.search": "Поиск навыков…",
    "mcp.title": "MCP",
    "themes.title": "Темы",
    "agent.select": "Выбор агента",
    "model.select": "Выбор модели",
    "model.agentTitle": "Модели агентов — клик, чтобы назначить",
    "model.agentNotConfigured": "не назначена",
    "model.agentAssignHint": "Назначить агенту {agent}",
    "model.agentAssignFailed": "Не удалось назначить модель агенту {agent}",
    "model.agentAssigned": "{agent} → {model}",
    "model.writesTo": "пишет в {path}",
    "variant.select": "Выбор варианта",
    "provider.connect": "Подключить провайдера",
    "provider.authMethod": "Способ авторизации",
    "provider.apiKey": "API-ключ",
    "provider.authCode": "Код авторизации",
    "session.rename": "Переименовать сессию",
    "network.stop": "Esc — остановить этот ход.",
    "network.resume": "Enter — продолжить сейчас.",
    "network.stopShort": "Esc — остановить.",
    "footer.getStarted": "Начните с",
    "footer.permissionOne": "Разрешение",
    "footer.permissionMany": "Разрешения",
    "export.filename": "Имя файла",
    "dialog.selectItem": "Выбрать пункт",
    "dialog.confirmHint": "Нажмите {key} ещё раз для подтверждения",
    "help.actions": "Нажмите {shortcut}, чтобы увидеть все действия и команды в любом контексте.",
    "console.switchOrg": "Сменить организацию",
    "workspace.warp": "Warp",
    "workspace.existing": "Существующее рабочее пространство",
    "plugins.title": "Плагины",
    "plugins.install": "Установить плагин",
    "tag.autocomplete": "Автодополнение",
    "dialog.messageActions": "Действия сообщения",
    "dialog.forkSession": "Форк сессии",
    "dialog.subagentActions": "Действия субагента",
    "dialog.stash": "Отложенное",
    "question.ownAnswer": "Свой ответ",
    "timeline.filterFilename": "Фильтр по имени файла",
    "palette.title": "Команды",
    "export.filenameLabel": "Имя файла:",
    "export.includeThinking": "Включить рассуждения",
    "export.includeToolDetails": "Включить детали инструментов",
    "export.includeAssistantMeta": "Включить метаданные ассистента",
    "export.openWithoutSaving": "Открыть без сохранения",
    "export.hintPress": "Нажмите",
    "export.hintToToggle": "чтобы переключить,",
    "export.hintToConfirm": "чтобы подтвердить",
    "export.hintConfirmReturn": "чтобы подтвердить,",
    "export.hintConfirmTab": "для параметров",
    "plugins.badgeBuiltIn": "Встроенный",
    "plugins.badgeBuiltInLong": "Встроенный плагин",
    "plugins.toggleScope": "Переключить область установки",
    "plugins.installing": "Установка плагина…",
    "plugins.nameRequired": "Укажите имя пакета плагина",
    "plugins.registryHint": "Проверьте доступ к npm-реестру и авторизацию, затем повторите.",
    "plugins.noTuiTarget": "У пакета нет TUI-цели для загрузки в этом приложении.",
    "plugins.installedShort": "Установлено: {name} ({scope}: {dir})",
    "plugins.loadedShort": "Загружено: {name} в текущей сессии.",
    "plugins.updateFailedShort": "Не удалось обновить плагин {name}",
    "plugins.loadFailed": "Плагин установлен, но загрузка не удалась. Смотрите логи; перезапустите TUI.",
    "plugins.internal": "Встроенный",
    "plugins.external": "Внешний",
    "whichKey.unknown": "Неизвестно",
    "session2.back": "Назад к сессии",
    "session2.clickExpand": "Клик — развернуть",
    "session2.clickCollapse": "Клик — свернуть",
    "session2.switchedAgent": "Агент переключён на ",
    "session2.switchedModel": "Модель переключена на ",
    "session2.thinking": "Думает",
    "session2.writingCommand": "Запись команды…",
    "session2.messages": "Сообщения",
    "session2.noMessages": "v2-сообщения ещё не загружены.",
    "session2.promptRegions": "Промпт сессии, разрешения, вопросы, сайдбар",
    "session2.promptRegionsDetail": "Эндпоинт v2 отдаёт только сообщения, поэтому эти области UI здесь не отображаются. Esc — вернуться в живую сессию.",
    "session2.unknownType": "Неизвестный тип сообщения",
    "session2.assistantContent": "Содержимое ассистента",
    "common.copied": "Скопировано",
    "provider.invalidCode": "Неверный код",
    "network.disconnected": "Сеть отключена",
    "network.reconnected": "Сеть восстановлена",
    "status.disabledInConfig": "Отключено в конфигурации",
    "sidebar.noSessions": "Нет сессий",
    "sidebar.noCommands": "Команды не настроены",
    "sidebar.noActiveSession": "Нет активной сессии",
    "sidebar.gettingStarted": "Начало работы",
    "sidebar.connectProvider": "Подключить провайдера",
    "autocomplete.noMatches": "Нет совпадений",
    "whichKey.noBindings": "Нет доступных привязок",
    "mcp.needsAuth": "Требуется авторизация",
    "sidebar.todo": "Задачи",
    "sidebar.modifiedFiles": "Изменённые файлы",
    "sidebar.changedFilesSummary": "файлов: {count} (+{added}/-{removed})",
    "sidebar.context": "Контекст",
    "mcp.connected": "Подключено",
    "mcp.disabled": "Отключено",
    "mcp.needsClientId": "Нужен client ID",
    "home.welcome": "Добро пожаловать в NoCowboy",
    "chat.inputPlaceholder": "Введите сообщение…",
    "sidebar.usage": "Использование токенов",
    "sidebar.backgroundProcesses": "Фоновые процессы",
    "sidebar.mcp": "MCP",
    "sidebar.lsp": "LSP",
    "sidebar.usage.input": "Ввод",
    "sidebar.usage.output": "Вывод",
    "sidebar.usage.cached": "Из кэша",
    "sidebar.usage.terminalBench": "Terminal Bench 2.0",
    "sidebar.usage.completion": "Выполнение",
    "sidebar.usage.costPerAttempt": "Стоимость / попытка",
    "sidebar.share": "Поделиться",
    "common.loading": "Загрузка…",
    "common.notSet": "не задано",
    "common.automatic": "автоматически",
    "common.inherit": "наследовать",
    "common.edit": "Изменить",
    "common.save": "Сохранить",
    "common.cancel": "Отмена",
    "common.close": "Закрыть",
    "common.search": "Поиск",
    "common.configured": "настроено",
    "common.on": "вкл",
    "common.off": "выкл",
    "common.default": "по умолчанию",
    "common.current": "текущее",
    "common.none": "нет",
    "common.allow": "разрешить",
    "common.ask": "спрашивать",
    "common.deny": "запретить",
    "common.connect": "Подключить",
    "common.provider": "Провайдер",
    "common.model": "Модель",
    "common.agent": "Агент",
    "common.context": "Контекст",
    "common.price": "Цена",
    "common.failed": "Ошибка",
    "common.copiedClipboard": "Скопировано в буфер обмена",
    "model.selectDefault": "Модель по умолчанию",
    "model.selectSmall": "Быстрая модель",
    "model.selectForAgent": "Модель для агента «{agent}»",
    "model.noProviders": "Нет подключённых провайдеров",
    "model.noProvidersDesc": "Сначала подключите провайдера — без него список моделей пуст.",
    "model.noModels": "У провайдера нет доступных моделей",
    "model.inheritDefaultOption": "Наследовать модель по умолчанию",
    "model.inheritDefaultOptionDesc": "Убрать явную модель у агента.",
    "model.automaticOption": "Автоматически",
    "model.automaticOptionDesc": "Выбирать первую доступную модель или быструю модель провайдера.",
    "model.idLabel": "ID",
    "model.contextLabel": "Контекст",
    "model.costLabel": "Стоимость",
    "model.connectProvider": "Подключить провайдера",
    "model.current": "текущая",
    "model.invalidFormat": "Неверный формат модели: {model}",
    "model.notValid": "Модель {model} недоступна",
    "model.favoriteRequired": "Сначала добавьте модель в избранное",
    "agent.selectDefault": "Агент по умолчанию",
    "agent.automaticOption": "Автоматически",
    "agent.automaticOptionDesc": "Первый доступный основной агент.",
    "agent.modelInherited": "наследует модель по умолчанию",
    "agent.modelCustom": "своя модель",
    "agent.notFound": "Агент не найден: {agent}",
    "agent.role.auto": "Диспетчер — выбирает, кто выполняет задачу.",
    "agent.role.worker": "Инженер — реализует, рефакторит, тестирует и отлаживает.",
    "agent.role.planner": "Планировщик — декомпозиция задач и критерии приёмки.",
    "agent.role.architect": "Архитектор — проектирование системы, ADR и компромиссы.",
    "agent.role.reviewer": "Ревьюер — проверяет работу по критериям приёмки.",
    "agent.role.nocowboy": "Собеседник — идеи, вопросы и разговоры.",
    "agent.role.title": "Служебный агент заголовков сессий.",
    "agent.role.summary": "Служебный агент кратких описаний.",
    "agent.role.compaction": "Служебный агент сжатия контекста.",
    "sidebar.loading": "Загрузка…",
    "network.waiting": "Ожидание сети…",
    "question.confirm": "Подтвердить",
    "question.review": "Просмотр",
    "status.paths": "Пути",
    "status.noMcp": "Нет MCP-серверов",
    "status.noFormatters": "Нет форматтеров",
    "status.noPlugins": "Нет плагинов",
    "status.connected": "Подключено",
    "error.resetTui": "Сбросить TUI",
    "error.exit": "Выход",
    "provider.waitingAuth": "Ожидание авторизации…",
    "process.notTracked": "Процесс больше не отслеживается.",
    "process.noOutput": "Вывода пока нет",
    "plugins.packagePlaceholder": "имя npm-пакета",
    "footer.freeModels": "В NoCowboy есть бесплатные модели — можно начать сразу.",
    "session.noActive": "Нет активной сессии",
    "session.commandFailed": "Команда не выполнена: {error}",
    "session.executed": "Выполнено: {command}",
    "session.commandError": "Ошибка команды: {error}",
    "session.shareCopied": "Ссылка на сессию скопирована в буфер обмена",
    "session.shareFailed": "Не удалось поделиться сессией",
    "session.forkFailed": "Не удалось создать форк сессии",
    "dialog.commandInfo.what": "Что делает",
    "dialog.commandInfo.when": "Когда использовать",
    "dialog.commandInfo.arguments": "Аргументы",
    "dialog.commandInfo.source": "Источник",
    "dialog.commandInfo.agent": "Агент",
    "dialog.commandInfo.model": "Модель",
    "commands.hint": "Нажмите на шаблон, чтобы посмотреть его, и запустите из карточки.",
    "commands.argumentsPlaceholder": "Аргументы (необязательно) — Enter отправить, Esc отмена",
    "commands.when": "когда: {when}",
    "session.shareCopyFailed": "Не удалось скопировать ссылку",
    "autopilot.sessionFailed": "Не удалось создать сессию",
    "autopilot.error": "Ошибка автопилота: {error}",
    "autopilot.pickAgentModel": "Сначала выберите агента и модель",
    "autopilot.runStarted": "Прогон роадмапа запущен",
    "autopilot.backlogImported": "Импорт бэклога завершён",
    "autopilot.commitFinished": "Коммит завершён",
    "backlog.importTitle": "Что добавить в роадмап?",
    "backlog.importPlaceholder": "Выберите, что перенести в docs/roadmap.json",
    "backlog.optionAll": "Всё — {files} файл(ов), {folders} папк(и)",
    "backlog.optionFiles": "Только файлы из корня — {files}",
    "backlog.optionFolder": "Папка {name} — {files} файл(ов)",
    "autopilot.armed": "Автопилот взведён",
    "autopilot.toggled": "Автопилот переключён",
    "autopilot.autoApproveFailed": "Не удалось {action} режим авто-подтверждения",
    "audit.runStarted": "Полный аудит запущен",
    "app.openSessionAutopilot": "Сначала откройте сессию, чтобы включить автопилот",
    "app.heapSnapshot": "Снимок памяти записан в {files}",
    "app.updating": "Обновление до v{version}…",
    "workspace.createFailed": "Не удалось создать рабочее пространство: {error}",
    "workspace.warpFailed": "Не удалось перенести сессию: {error}",
    "provider.credentialSaved": "Учётные данные для {provider} сохранены. Настройте провайдера в файле конфигурации.",
    "console.switchedOrg": "Переключено на {org}",
    "session.notFound": "Сессия не найдена: {session}",
    "session.exported": "Сессия экспортирована в {file}",
    "session.copyFailed": "Не удалось скопировать в буфер обмена",
    "session.shareConsentTitle": "Поделиться сессией",
    "session.shareConsentBody": "Вы уверены, что хотите поделиться этой сессией?",
    "session.compactNoProvider": "Подключите провайдера, чтобы сжать сессию",
    "session.unshared": "Доступ к сессии отменён",
    "session.unshareFailed": "Не удалось отменить доступ к сессии",
    "session.messageCopied": "Сообщение скопировано в буфер обмена",
    "session.noTextParts": "В последнем ответе нет текста",
    "session.noAssistantMessages": "Ответы ассистента не найдены",
    "session.transcriptCopied": "Транскрипт сессии скопирован",
    "session.transcriptCopyFailed": "Не удалось скопировать транскрипт",
    "session.exportFailed": "Не удалось экспортировать сессию",
    "session.unknownError": "Неизвестная ошибка",
    "session.noTextContent": "В последнем ответе нет текстового содержимого",
    "feedback.disabled": "Обратная связь отключена: телеметрия выключена",
    "feedback.noMessages": "Сообщения ассистента не найдены",
    "dialog.message.revert": "Откатить",
    "dialog.message.revertDesc": "отменить сообщения и изменения файлов",
    "dialog.message.copy": "Копировать",
    "dialog.message.copyDesc": "текст сообщения в буфер обмена",
    "dialog.message.fork": "Форк",
    "dialog.message.forkDesc": "создать новую сессию",
    "footer.providersHook": "Подключите одного из 75+ провайдеров, чтобы использовать другие модели — Claude, GPT, Gemini и др.",
    "permission.patterns": "Шаблоны",
    "permission.keepRunning": "Сессия продолжит работу, несмотря на повторные сбои.",
    "error.fatal": "Произошла критическая ошибка!",
    "permission.externalDirectory": "Доступ к внешнему каталогу {dir}",
    "search.commandsPlaceholder": "Поиск команд…",
    "search.genericPlaceholder": "Поиск…",
    "dialog.escHint": "esc — выйти",
    "dialog.promptPlaceholder": "Введите текст",
    "session.exitShellMode": "выйти из режима оболочки",
    "session.backgroundProcess": "фоновый процесс",
    "question.dismiss": "закрыть",
    "permission.shellCommand": "Команда оболочки",
    "permission.startBackgroundProcess": "Запустить фоновый процесс",
    "footer.hintCloseCommandInfo": "esc — закрыть",
    "sidebar.context.tokens": "{tokens} токенов",
    "sidebar.context.used": "использовано {percent}%",
    "balance.title": "Балансы провайдеров",
    "balance.hint": "↑/↓ выбор · Enter подробнее · r обновить · c настройки · esc закрыть",
    "balance.autoOff": "автообновление выключено",
    "balance.loading": "Обновление…",
    "balance.notConnected": "не подключен",
    "balance.unsupported": "Баланс недоступен через API",
    "balance.updated": "обновл. {ago}",
    "balance.total": "Итого доступно",
    "balance.otherCurrency": "также {amount} {currency}",
    "balance.spentToday": "Потрачено сегодня",
    "balance.spentWeek": "Потрачено за неделю",
    "balance.spentMonth": "Потрачено за месяц",
    "balance.mostUsed": "Самый используемый",
    "balance.projected": "Хватит ещё примерно на {days} дн.",
    "balance.totalSpent": "Потрачено всего: {amount}",
    "balance.tierNormal": "×1 обычный",
    "balance.tierPeak": "×2 пик",
    "balance.historyBalance": "Баланс за 7 дней",
    "balance.noStats": "Статистика недоступна через API",
    "balance.history": "Расход за 7 дней",
    "balance.noHistory": "История появится после нескольких дней использования",
    "balance.rateLimit": "Лимит: {remaining}/{limit} запросов в минуту",
    "balance.keyLimit": "Остаток лимита ключа: {amount}",
    "balance.freeTier": "бесплатный тариф",
    "balance.granted": "Бонусные: {amount}",
    "balance.toppedUp": "Оплаченные: {amount}",
    "balance.details": "Подробности",
    "balance.reload": "обновить",
    "balance.settings": "настройки",
    "balance.empty": "Нет подключённых провайдеров",
    "settings.section.balance": "Баланс",
    "settings.field.balanceAuto": "Автообновление баланса",
    "settings.field.balanceAutoDesc": "Обновлять открытую панель балансов по таймеру.",
    "settings.field.balanceMinutes": "Интервал обновления баланса (мин)",
    "settings.field.balanceMinutesDesc": "Как часто обновлять балансы, пока панель открыта. По умолчанию 5 минут.",
    "settings.field.balanceWarning": "Порог предупреждения баланса ($)",
    "settings.field.balanceWarningDesc": "Ниже этого значения баланс подсвечивается жёлтым.",
    "settings.field.balanceError": "Критический порог баланса ($)",
    "settings.field.balanceErrorDesc": "Ниже этого значения баланс подсвечивается красным.",
    "settings.field.balanceHidden": "Скрытые провайдеры в балансах",
    "settings.field.balanceHiddenDesc": "Id провайдеров через запятую — они не будут показываться в панели балансов.",
    "notification.sessionAborted": "Сессия прервана",
    "notification.modelStopped": "Модель перестала отвечать",
    "notification.sessionError": "Ошибка сессии",
    "notification.question": "Требуется ответ на вопрос",
    "notification.permissionRequired": "Требуется разрешение",
    "notification.done": "Сессия завершена",
    "status.interrupt": "прервать",
    "status.interruptAgain": "ещё раз, чтобы прервать",
    "status.interruptStopped": "Сессия остановлена",
    "status.interruptFailed": "Не удалось остановить сессию",
    "status.interruptTimeout": "Сервер не ответил — перезапустите NoCowboy",
    "status.againToExit": "ещё раз для выхода",
    "status.agents": "агенты",
    "status.shell": "Оболочка",
    "status.stallFirstEvent": "Провайдер медленно отвечает — ждём первый токен",
    "status.stallBetweenEvents": "Провайдер перестал отвечать",
    "status.stallAborting": "прерывание через {seconds}с",
    "status.system": "Система:",
    "status.workspace": "Рабочее пространство",
    "status.workspaceNew": "(новое: {type})",
    "status.workspaceCreating": "Создание {type}",
    "status.retryErrorTitle": "Ошибка повтора",
    "status.retryClickExpand": " (нажмите, чтобы раскрыть)",
    "status.retryIn": "повтор через {duration} ",
    "status.retryAttempt": "попытка #{attempt}",
    "status.geminiBusy": "gemini сейчас перегружен",
    "status.subagent": "Субагент",
    "status.parent": "Родитель",
    "status.previous": "Пред.",
    "status.next": "След.",
    "status.of": "{index} из {total}",
    "status.ok": "ок",
    "status.processing": "обработка…",
    "status.submit": "отправить",
    "status.working": "Работа…",
    "status.select": "выбор",
    "status.toggle": "переключить",
    "status.confirm": "подтвердить",
    "status.loading": "⋯ Загрузка",
    "status.scope": "область:",
    "status.tabToggle": "(tab — переключить)",
    "status.pageScroll": "pageup/pagedown — прокрутка",
    "status.copy": "копировать",
    "status.goHome": "на главную",
    "status.queued": "В ОЧЕРЕДИ",
    "status.force": "[принудительно]",
    "status.initializing": "↳ Инициализация…",
    "status.redoHint": "{shortcut} или /redo для восстановления",
    "status.messagesReverted": "сообщений отменено: {count}",
    "status.active": "активен",
    "status.inactive": "неактивен",
    "status.unknownRoute": "Неизвестный маршрут плагина: {id}",
    "status.restarting": "перезапуск",
    "status.restart": "перезапустить",
    "status.global": "глобально",
    "status.local": "локально",
    "status.command": "Команда:",
    "status.outputBuffer": "Буфер вывода",
    "status.back": "назад",
    "status.stop": "остановить",
    "status.help": "Помощь",
    "status.reportIssue": "Сообщите о проблеме.",
    "status.copyIssueUrl": "Скопировать ссылку на issue (данные ошибки уже вписаны)",
    "status.viewSubagents": "показать субагентов",
    "status.interrupted": " · прервано",
    "status.missingData": "НЕТ ДАННЫХ",
    "status.agentBadge": "агент",
    "status.model": "Модель",
    "status.family": "Семейство",
    "status.released": "Выпущена",
    "status.input": "Ввод",
    "status.output": "Вывод",
    "status.cached": "Из кэша",
    "status.avgCost": "Средняя цена",
    "status.context": "Контекст",
    "status.completion": "Выполнение",
    "status.costPerAttempt": "Цена / попытка",
    "status.reasoning": "Рассуждения",
    "status.yes": "Да",
    "status.caps": "Возможности",
    "status.errorTitle": "Ошибка",
    "status.errorMessage": "Произошла ошибка. Подробности в логах.",
    "process.stopping": "остановка…",
    "process.restarting": "перезапуск…",
    "dialog.enterRun": "enter — запустить",
    "dialog.fileDiff": "Diff файла",
    "dialog.commandsHint": "команды",
    "session.shellLabel": "Оболочка",
    "session.shellTitleWithDir": "{desc} в {dir}",
    "permission.startBackgroundProcessWithDesc": "Запустить фоновый процесс: {desc}",
    "session.thinkingPrefix": "Рассуждения: ",
    "session.thoughtPrefix": "Мысли: ",
    "session.thoughtFor": "Размышлял ",
    "session.thinkingLabel": "Размышления",
    "suggestion.dismissed": "Отклонено",
    "suggestion.suggesting": "Предлагаю следующий шаг…",
    "suggestion.suggestedNextStep": "Рекомендуемый шаг",
    "suggestion.accepted": "Принято: {label}",
    "filePicker.attachTitle": "Прикрепить файл — {dir}",
    "filePicker.filterPlaceholder": "Фильтр по имени",
    "indexing.defaultValue": "по умолчанию ({value})",
    "indexing.defaultPlaceholder": "По умолчанию: {value}",
    "indexing.providerSettings": "{provider} — настройки",
    "session.bgList": "Фоновые процессы",
    "session.bgLogs": "Логи фонового процесса: {desc}",
    "session.bgStatus": "Статус фонового процесса: {desc}",
    "session.bgStop": "Остановить фоновый процесс: {desc}",
    "session.bgRestart": "Перезапустить фоновый процесс: {desc}",
    "session.bgStart": "Запустить фоновый процесс: {desc}",
    "session.bgRunning": "{count} выполняется",
    "permission.patternPrefix": "Шаблон: ",
    "permission.queryPrefix": "Запрос: ",
    "session.createFailedMessage": "Не удалось создать сессию. Подробности в консоли.",
    "session.chdirFailed": "Не удалось сменить каталог на ",
  }

  const en: Strings = {
    "sidebar.sessions": "Sessions",
    "sidebar.settings": "Settings",
    "sidebar.newSession": "New Session",
    "sidebar.search": "Search",
    "sidebar.today": "Today",
    "sidebar.yesterday": "Yesterday",
    "sidebar.earlier": "Earlier",
    "sidebar.pinned": "Pinned",
    "sidebar.info": "Info",
    "sidebar.history": "History",
    "sidebar.templates": "Templates",
    "sidebar.roadmap": "Roadmap",
    "sidebar.activity": "Activity",
    "sidebar.problems": "Problems",
    "sidebar.tabHint": "{name} · alt+←/→",
    "problems.working": "Working",
    "problems.waiting": "Waiting",
    "problems.stalled": "Stalled",
    "problems.loop": "Loop",
    "problems.zombie": "Zombie",
    "problems.nudge": "nudge",
    "problems.handoff": "handoff",
    "problems.empty": "No problems",
    "problems.nudgeMessage": "Keep working: agent {agent} has not moved the task for a while. Recheck the current step and take the next one.",
    "problems.nudgeSent": "Nudge sent to {agent}",
    "problems.nudgeFailed": "Failed to send the nudge",
    "problems.handoffSummary": "Context handoff for agent {agent} after a progress stall",
    "problems.handoffSaved": "Handoff saved for {agent}",
    "problems.handoffFailed": "Failed to save the handoff",
    "screen.chat": "Chat",
    "screen.api": "API",
    "screen.git": "Git",
    "screen.db": "DB",
    "screen.files": "Files",
    "screen.edit": "Edit",
    "screen.placeholder": "{name} — coming soon",
    "external.missing": "not installed",
    "external.install": "Install:",
    "external.afterInstall": "After installing, switch to another tab and back.",
    "external.failed": "Launch failed",
    "external.terminated": "process exited",
    "external.restart": "Enter — run again",
    "external.detachHint": "Ctrl+\\ — tabs",
    "files.changed": "Changed files",
    "files.project": "Project",
    "files.empty": "No changed files",
    "files.parent": "Up",
    "editor.title": "Editor",
    "editor.noFile": "No files open",
    "editor.loading": "Loading file…",
    "editor.fileNotFound": "File not found",
    "editor.binaryFile": "Binary file — preview unavailable",
    "editor.backToChat": "Chat",
    "editor.lines": "{count} lines",
    "editor.truncated": "Showing the first {count} lines",
    "editor.view": "View",
    "editor.diff": "Diff",
    "editor.edit": "Edit",
    "editor.save": "Save",
    "editor.saved": "File saved",
    "editor.saveFailed": "Could not save the file",
    "editor.dirty": "● unsaved",
    "editor.diffUnavailable": "No changes for this file",
    "activity.empty": "No operations yet.",
    "activity.running": "Running…",
    "activity.stop": "stop",
    "activity.restart": "restart",
    "activity.stopTurn": "stop turn",
    "activity.systemIdle": "SYSTEM: idle",
    "activity.systemWorking": "SYSTEM: working · {tools} tool(s) running",
    "activity.systemAuditing": "SYSTEM: auditing the roadmap · {tools} tool(s) running",
    "activity.systemBackground": "SYSTEM: idle · {count} background process(es)",
    "activity.systemUnresponsive": "SYSTEM: unresponsive — no activity for {seconds}s",
    "activity.stopping": "Stopping…",
    "activity.stopDone": "Process stopped",
    "activity.restartDone": "Process restarted",
    "activity.stopProcessFailed": "Failed to stop process",
    "activity.restartProcessFailed": "Failed to restart process",
    "activity.stopTurnFailed": "Failed to stop the turn",
    "agents.title": "Agents",
    "agents.main": "Main agent",
    "agents.subagent": "Subagent",
    "roadmap.title": "Roadmap",
    "roadmap.inProgress": "In progress",
    "roadmap.inReview": "In review",
    "roadmap.merged": "Merged",
    "roadmap.queued": "Queued",
    "roadmap.noActive": "No active items",
    "roadmap.archivedSection": "Archived — abandoned/removed",
    "roadmap.completed": "Completed",
    "roadmap.doneAction": "mark done",
    "roadmap.hideAction": "hide",
    "roadmap.blocked": "Blocked",
    "roadmap.showHidden": "Show hidden ({count})",
    "roadmap.markDoneTitle": "Mark done",
    "roadmap.markDoneMessage":
      "Mark \"{id}\" done? Its status becomes merged only when a recorded merge-audit artifact proves the code is in the trunk; without one the write is rejected.",
    "roadmap.markedDone": "\"{id}\" marked done",
    "roadmap.markFailed": "Could not mark \"{id}\" done",
    "roadmap.sentMerged": "\"{id}\" is merged; audit #2 will complete it",
    "roadmap.empty": "No roadmap items",
    "roadmap.unavailable": "Roadmap unavailable",
    "roadmap.unknown": "Unknown",
    "roadmap.unknownHint": "Entries without an id, with a duplicate id, or with an unknown status are not part of the plan and are ignored by the run.",
    "roadmap.mismatch": "Roadmap accounting mismatch: {accounted} of {total} accounted",
    "roadmap.auditWaiting": "Waiting for audit #2",
    "roadmap.auditAutoRun": "Audit #2 runs automatically at the end of the run.",
    "roadmap.auditAutoNextRun": "Audit #2 runs at the start of the next run.",
    "roadmap.auditLastFailed": "Audit #2: FAIL · {reason}",
    "roadmap.auditPassed": "Audit #2 passed",
    "roadmap.auditFailed": "Audit #2 failed",
    "roadmap.auditBlockedByRunning": "Audit after in-progress work finishes",
    "roadmap.ticketStatus": "Status",
    "roadmap.ticketAgent": "Agent",
    "roadmap.ticketCreated": "Created",
    "roadmap.ticketChanged": "Changed",
    "roadmap.ticketLoading": "Loading…",
    "roadmap.ticketNotFound": "Ticket file not found",
    "roadmap.ticketEmpty": "Ticket is empty",
    "roadmap.ticketCreate": "Create file",
    "roadmap.ticketEditEmpty": "Edit",
    "roadmap.ticketCreatedToast": "Ticket file created",
    "roadmap.ticketCreateFailed": "Could not create the ticket file",
    "roadmap.ticketEditFailed": "Could not open the editor",
    "roadmap.ticketNoEditor": "No editor configured (EDITOR/VISUAL)",
    "roadmap.ticketExpectedPath": "Expected path: {path}",
    "roadmap.ticketInvalidID": "Invalid id — the file cannot be created",
    "roadmap.ticketUnknownStatus": "Unknown",
    "roadmap.ticketArchived": "Archived",
    "roadmap.ticketReadFailed": "Could not read the file",
    "sessions.allWorktrees": "Sessions (all worktrees)",
    "sessions.currentWorktree": "Sessions (current worktree)",
    "dialog.ok": "OK",
    "dialog.cancel": "Cancel",
    "dialog.close": "Close",
    "dialog.save": "Save",
    "dialog.confirm": "Confirm",
    "dialog.discard": "Discard",
    "settings.title": "Settings",
    "settings.language": "Language",
    "settings.model": "Model",
    "settings.theme": "Theme",
    "settings.provider": "Provider",
    "settings.instructions": "Instructions",
    "settings.about": "About",
    "settings.restart": "Restart",
    "settings.languagePinned": "Language is pinned in tui.json",
    "settings.section.providers": "Providers",
    "settings.section.model": "Default models",
    "settings.section.agent": "Agents",
    "settings.section.permissions": "Permissions",
    "settings.section.compaction": "Compaction & Budget",
    "settings.section.tools": "Tools",
    "settings.defaultModel": "Default model",
    "settings.defaultModelDesc": "Used by every agent that does not override it.",
    "settings.smallModel": "Small model",
    "settings.smallModelDesc": "For cheap tasks: titles, summaries, drafts.",
    "settings.defaultAgent": "Default agent",
    "settings.defaultAgentDesc": "Starts a new session when no agent is selected.",
    "settings.agentModel": "{agent} — model",
    "settings.agentModelDesc": "A custom model for this agent. Otherwise the default model applies.",
    "settings.inheritDefault": "Inherit the default",
    "settings.inheritValue": "inherits: {model}",
    "settings.automaticFirst": "automatic (first available)",
    "settings.automaticSmall": "automatic (provider's small model)",
    "settings.notSet": "not set",
    "settings.connectProvider": "Connect a provider",
    "settings.addMcp": "Add MCP server",
    "settings.configuredLocked": "configured manually — edit the config file",
    "settings.enterSave": "Enter to save",
    "settings.escapeCancel": "Esc to cancel",
    "settings.saveFailed": "Failed to save: {field}",
    "settings.saved": "Saved",
    "settings.effectiveModel": "effective: {model} (source: {source})",
    "settings.sourceGlobal": "global",
    "settings.sourceProject": "project",
    "settings.sourceDefault": "default",
    "settings.selectValue": "Select a value",
    "settings.providersHint": "Models come only from connected providers.",
    "settings.providerConnected": "Connected",
    "settings.providerNotConnected": "Not connected",
    "settings.permission.bash": "Shell commands",
    "settings.permission.bashDesc": "Running bash commands and their arguments.",
    "settings.permission.edit": "File edits",
    "settings.permission.editDesc": "Editing, creating and deleting project files.",
    "settings.permission.webfetch": "Web fetch",
    "settings.permission.webfetchDesc": "Downloading pages and files from URLs.",
    "settings.permission.websearch": "Web search",
    "settings.permission.websearchDesc": "Searching the web for information.",
    "settings.permission.task": "Launch subagents",
    "settings.permission.taskDesc": "Delegating work to child agents.",
    "settings.permission.external_directory": "External directories",
    "settings.permission.external_directoryDesc": "Accessing files outside the working directory.",
    "settings.permission.allowDesc": "Allowed without asking.",
    "settings.permission.askDesc": "Ask for confirmation.",
    "settings.permission.denyDesc": "Always denied.",
    "settings.permission.defaultDesc": "Use the global rules.",
    "settings.field.compactionAuto": "Auto compaction",
    "settings.field.compactionAutoDesc": "Compact the context as it fills up.",
    "settings.field.compactionPrune": "Prune old tool output",
    "settings.field.compactionPruneDesc": "Drop stale tool results.",
    "settings.field.compactionThreshold": "Compaction threshold %",
    "settings.field.compactionThresholdDesc": "Model window percentage that triggers compaction.",
    "settings.field.contextProfile": "Context profile",
    "settings.field.contextProfileDesc": "How much of the model window a task may occupy.",
    "settings.field.maxCost": "Max cost, USD",
    "settings.field.maxCostDesc": "Maximum cost of one session.",
    "settings.field.maxTokens": "Max tokens",
    "settings.field.maxTokensDesc": "Maximum tokens per session.",
    "settings.field.webfetch": "Web fetch",
    "settings.field.webfetchDesc": "Enable the page-fetch tool.",
    "settings.field.websearch": "Web search",
    "settings.field.websearchDesc": "Enable the web-search tool.",
    "settings.field.lsp": "LSP",
    "settings.field.lspDesc": "Diagnostics, hints and navigation from language servers.",
    "settings.field.worktreeTimeout": "Worktree operation timeout (ms)",
    "settings.field.worktreeTimeoutDesc": "How long a hung git command may run before it is killed. Default: 120000 (2 minutes).",
    "settings.field.worktreeStall": "No-output threshold (ms)",
    "settings.field.worktreeStallDesc": "How long without output before a stall warning is shown. Default: 60000 (1 minute).",
    "settings.field.feedbackVerbosity": "Operation detail",
    "settings.field.feedbackVerbosityDesc": "Minimum: start and end only. Normal: key steps and the last lines. Verbose: the whole output.",
    "tool.worktree.merge": "Worktree merge",
    "tool.worktree.running": "Running…",
    "tool.worktree.cancelled": "Operation cancelled by the user",
    "tool.worktree.timeout": "Operation timed out",
    "tool.worktree.stall": "No output — the process is not responding",
    "tool.worktree.conflict": "Merge conflict",
    "tool.worktree.elapsed": "{seconds}s elapsed",
    "tool.worktree.hint.cancel": "Esc — cancel and keep the worktree",
    "tool.worktree.hint.retry": "You can retry the operation",
    "tool.worktree.hint.log": "Log: {path}",
    "tool.worktree.done": "Completed",
    "tool.worktree.failed": "Error",
    "tool.commit.title": "Commit",
    "tool.commit.running": "Committing…",
    "tool.commit.done": "Commit complete",
    "tool.commit.failed": "Commit failed",
    "tool.collapse": "collapse",
    "tool.expand": "expand",
    "tool.moreLines": "more lines: {count}",
    "settings.field.indexing": "Code indexing",
    "settings.field.indexingDesc": "Semantic project search. Needs more memory.",
    "indexing.disabled": "Indexing disabled.",
    "indexing.qdrantWarning": "Qdrant Compatibility Warning",
    "indexing.errorTitle": "Code Indexing Error",
    "settings.field.mcp": "MCP · {server}",
    "settings.field.mcpDesc": "Connection for the {server} MCP server.",
    "error.generic": "An error occurred",
    "error.timeout": "Request timed out",
    "error.notFound": "Not found",
    "error.permissionDenied": "Permission denied",
    "status.ready": "Ready",
    "status.thinking": "Thinking…",
    "status.writing": "Writing…",
    "status.agentWorking": "Agent working…",
    "status.agentsWorking": "Agents working…",
    "status.error": "Error",
    "status.toolCall": "Tool call",
    "session.empty": "No active sessions",
    "session.agent": "Agent",
    "session.context": "Context",
    "search.placeholder": "Search sessions…",
    "search.noResults": "No results found",
    "permission.title": "Confirmation required",
    "permission.allow": "Allow",
    "permission.allowAlways": "Allow always",
    "permission.reject": "Reject",
    "permission.configAlways": "Config edits always require confirmation",
    "skills.title": "Skills",
    "skills.search": "Search skills...",
    "mcp.title": "MCPs",
    "themes.title": "Themes",
    "agent.select": "Select agent",
    "model.select": "Select model",
    "model.agentTitle": "Agent Models — click a model to assign",
    "model.agentNotConfigured": "not configured",
    "model.agentAssignHint": "Assign to {agent}",
    "model.agentAssignFailed": "Failed to assign a model to {agent}",
    "model.agentAssigned": "{agent} → {model}",
    "model.writesTo": "writes to {path}",
    "variant.select": "Select variant",
    "provider.connect": "Connect a provider",
    "provider.authMethod": "Select auth method",
    "provider.apiKey": "API key",
    "provider.authCode": "Authorization code",
    "session.rename": "Rename Session",
    "network.stop": "Press Esc to stop this turn.",
    "network.resume": "Press Enter to resume now.",
    "network.stopShort": "Press Esc to stop.",
    "footer.getStarted": "Get started",
    "footer.permissionOne": "Permission",
    "footer.permissionMany": "Permissions",
    "export.filename": "Enter filename",
    "dialog.selectItem": "Select item",
    "dialog.confirmHint": "Press {key} again to confirm",
    "help.actions": "Press {shortcut} to see all available actions and commands in any context.",
    "console.switchOrg": "Switch org",
    "workspace.warp": "Warp",
    "workspace.existing": "Existing Workspace",
    "plugins.title": "Plugins",
    "plugins.install": "Install plugin",
    "tag.autocomplete": "Autocomplete",
    "dialog.messageActions": "Message Actions",
    "dialog.forkSession": "Fork session",
    "dialog.subagentActions": "Subagent Actions",
    "dialog.stash": "Stash",
    "question.ownAnswer": "Type your own answer",
    "timeline.filterFilename": "Filter by filename",
    "palette.title": "Commands",
    "export.filenameLabel": "Filename:",
    "export.includeThinking": "Include thinking",
    "export.includeToolDetails": "Include tool details",
    "export.includeAssistantMeta": "Include assistant metadata",
    "export.openWithoutSaving": "Open without saving",
    "export.hintPress": "Press",
    "export.hintToToggle": "to toggle,",
    "export.hintToConfirm": "to confirm",
    "export.hintConfirmReturn": "to confirm,",
    "export.hintConfirmTab": "for options",
    "plugins.badgeBuiltIn": "Built-in",
    "plugins.badgeBuiltInLong": "Built-in plugin",
    "plugins.toggleScope": "Toggle install scope",
    "plugins.installing": "Installing plugin...",
    "plugins.nameRequired": "Plugin package name is required",
    "plugins.registryHint": "Check npm registry/auth settings and try again.",
    "plugins.noTuiTarget": "Package has no TUI target to load in this app.",
    "plugins.installedShort": "Installed {name} ({scope}: {dir})",
    "plugins.loadedShort": "Loaded {name} in current session.",
    "plugins.updateFailedShort": "Failed to update plugin {name}",
    "plugins.loadFailed": "Installed plugin, but runtime load failed. See console/logs; restart TUI to retry.",
    "plugins.internal": "Internal",
    "plugins.external": "External",
    "whichKey.unknown": "Unknown",
    "session2.back": "Back to session",
    "session2.clickExpand": "Click to expand",
    "session2.clickCollapse": "Click to collapse",
    "session2.switchedAgent": "Switched agent to ",
    "session2.switchedModel": "Switched model to ",
    "session2.thinking": "Thinking",
    "session2.writingCommand": "Writing command...",
    "session2.messages": "Messages",
    "session2.noMessages": "No v2 messages loaded from useSyncV2 yet.",
    "session2.promptRegions": "Session prompt, permission prompt, question prompt, sidebar",
    "session2.promptRegionsDetail": "The v2 message endpoint only exposes messages, so these session UI regions cannot be rendered here. Press Esc to return to the live session.",
    "session2.unknownType": "Unknown message type",
    "session2.assistantContent": "Assistant content",
    "common.copied": "Successfully copied",
    "provider.invalidCode": "Invalid code",
    "network.disconnected": "Network disconnected",
    "network.reconnected": "Network reconnected",
    "status.disabledInConfig": "Disabled in configuration",
    "sidebar.noSessions": "No sessions",
    "sidebar.noCommands": "No commands configured",
    "sidebar.noActiveSession": "No active session",
    "sidebar.gettingStarted": "Getting started",
    "sidebar.connectProvider": "Connect provider",
    "autocomplete.noMatches": "No matching items",
    "whichKey.noBindings": "No reachable bindings",
    "mcp.needsAuth": "Needs auth",
    "sidebar.todo": "Todo",
    "sidebar.modifiedFiles": "Modified Files",
    "sidebar.changedFilesSummary": "{count} files (+{added}/-{removed})",
    "sidebar.context": "Context",
    "mcp.connected": "Connected",
    "mcp.disabled": "Disabled",
    "mcp.needsClientId": "Needs client ID",
    "home.welcome": "Welcome to NoCowboy",
    "settings.providers": "Providers",
    "settings.codeIndexing": "Code Indexing",
    "settings.agentModels": "Agent Models",
    "settings.agentModelsCta": "Assign a model to an agent →",
    "settings.lsp": "LSP",
    "settings.mcpServers": "MCP Servers",
    "status.enabled": "Enabled",
    "status.disabled": "Disabled",
    "status.unknown": "Unknown",
    "chat.inputPlaceholder": "Type a message…",
    "sidebar.usage": "Token Usage",
    "sidebar.backgroundProcesses": "Background Processes",
    "sidebar.mcp": "MCP",
    "sidebar.lsp": "LSP",
    "sidebar.usage.input": "Input",
    "sidebar.usage.output": "Output",
    "sidebar.usage.cached": "Cached",
    "sidebar.usage.terminalBench": "Terminal Bench 2.0",
    "sidebar.usage.completion": "Completion",
    "sidebar.usage.costPerAttempt": "Cost / attempt",
    "sidebar.share": "Share",
    "common.loading": "Loading…",
    "common.notSet": "not set",
    "common.automatic": "automatic",
    "common.inherit": "inherit",
    "common.edit": "Edit",
    "common.save": "Save",
    "common.cancel": "Cancel",
    "common.close": "Close",
    "common.search": "Search",
    "common.configured": "configured",
    "common.on": "on",
    "common.off": "off",
    "common.default": "default",
    "common.current": "current",
    "common.none": "none",
    "common.allow": "allow",
    "common.ask": "ask",
    "common.deny": "deny",
    "common.connect": "Connect",
    "common.provider": "Provider",
    "common.model": "Model",
    "common.agent": "Agent",
    "common.context": "Context",
    "common.price": "Price",
    "common.failed": "Failed",
    "common.copiedClipboard": "Copied to clipboard",
    "model.selectDefault": "Default model",
    "model.selectSmall": "Small model",
    "model.selectForAgent": "Model for {agent}",
    "model.noProviders": "No providers connected",
    "model.noProvidersDesc": "Connect a provider first — otherwise the model list is empty.",
    "model.noModels": "This provider has no available models",
    "model.inheritDefaultOption": "Inherit the default model",
    "model.inheritDefaultOptionDesc": "Remove the explicit model from this agent.",
    "model.automaticOption": "Automatic",
    "model.automaticOptionDesc": "Use the first available model or the provider's small model.",
    "model.idLabel": "ID",
    "model.contextLabel": "Context",
    "model.costLabel": "Cost",
    "model.connectProvider": "Connect a provider",
    "model.current": "current",
    "model.invalidFormat": "Invalid model format: {model}",
    "model.notValid": "Model {model} is not available",
    "model.favoriteRequired": "Add a favorite model first",
    "agent.selectDefault": "Default agent",
    "agent.automaticOption": "Automatic",
    "agent.automaticOptionDesc": "The first available primary agent.",
    "agent.modelInherited": "inherits the default model",
    "agent.modelCustom": "custom model",
    "agent.notFound": "Agent not found: {agent}",
    "agent.role.auto": "Dispatcher — decides which agent runs the task.",
    "agent.role.worker": "Engineer — implements, refactors, tests and debugs.",
    "agent.role.planner": "Planner — task breakdown and acceptance criteria.",
    "agent.role.architect": "Architect — system design, ADRs and trade-offs.",
    "agent.role.reviewer": "Reviewer — checks work against acceptance criteria.",
    "agent.role.nocowboy": "Companion — ideas, questions and conversations.",
    "agent.role.title": "Internal agent for session titles.",
    "agent.role.summary": "Internal agent for short summaries.",
    "agent.role.compaction": "Internal agent for context compaction.",
    "sidebar.loading": "Loading…",
    "network.waiting": "Waiting for network…",
    "question.confirm": "Confirm",
    "question.review": "Review",
    "status.paths": "Paths",
    "status.noMcp": "No MCP Servers",
    "status.noFormatters": "No Formatters",
    "status.noPlugins": "No Plugins",
    "status.connected": "Connected",
    "error.resetTui": "Reset TUI",
    "error.exit": "Exit",
    "provider.waitingAuth": "Waiting for authorization…",
    "process.notTracked": "Process is no longer tracked.",
    "process.noOutput": "No output yet",
    "plugins.packagePlaceholder": "npm package name",
    "footer.freeModels": "NoCowboy includes free models so you can start immediately.",
    "session.noActive": "No active session",
    "session.commandFailed": "Command failed: {error}",
    "session.executed": "Executed: {command}",
    "session.commandError": "Command error: {error}",
    "session.shareCopied": "Share URL copied to clipboard!",
    "session.shareFailed": "Failed to share session",
    "session.forkFailed": "Failed to fork session",
    "dialog.commandInfo.what": "What it does",
    "dialog.commandInfo.when": "When to use",
    "dialog.commandInfo.arguments": "Arguments",
    "dialog.commandInfo.source": "Source",
    "dialog.commandInfo.agent": "Agent",
    "dialog.commandInfo.model": "Model",
    "commands.hint": "Click a template to inspect it — run it from the card.",
    "commands.argumentsPlaceholder": "Arguments (optional) — Enter to submit, Esc to cancel",
    "commands.when": "when: {when}",
    "session.shareCopyFailed": "Failed to copy URL to clipboard",
    "autopilot.sessionFailed": "Creating a session failed",
    "autopilot.error": "Autopilot error: {error}",
    "autopilot.pickAgentModel": "Pick an agent and model first",
    "autopilot.runStarted": "Roadmap run started",
    "autopilot.backlogImported": "Backlog import finished",
    "autopilot.commitFinished": "Commit finished",
    "backlog.importTitle": "What should be added to the roadmap?",
    "backlog.importPlaceholder": "Choose what to move into docs/roadmap.json",
    "backlog.optionAll": "Everything — {files} file(s), {folders} folder(s)",
    "backlog.optionFiles": "Root files only — {files}",
    "backlog.optionFolder": "Folder {name} — {files} file(s)",
    "autopilot.armed": "Autopilot armed",
    "autopilot.toggled": "Autopilot toggled",
    "autopilot.autoApproveFailed": "Failed to {action} auto-approve mode",
    "audit.runStarted": "Full audit started",
    "app.openSessionAutopilot": "Open a session first to arm autopilot",
    "app.heapSnapshot": "Heap snapshot written to {files}",
    "app.updating": "Updating to v{version}...",
    "workspace.createFailed": "Failed to create workspace: {error}",
    "workspace.warpFailed": "Failed to warp session: {error}",
    "provider.credentialSaved": "Saved credential for {provider}. Configure it in the config file to use it.",
    "console.switchedOrg": "Switched to {org}",
    "session.notFound": "Session not found: {session}",
    "session.exported": "Session exported to {file}",
    "session.copyFailed": "Failed to copy to clipboard",
    "session.shareConsentTitle": "Share Session",
    "session.shareConsentBody": "Are you sure you want to share it?",
    "session.compactNoProvider": "Connect a provider to summarize this session",
    "session.unshared": "Session unshared successfully",
    "session.unshareFailed": "Failed to unshare session",
    "session.messageCopied": "Message copied to clipboard!",
    "session.noTextParts": "No text parts found in last assistant message",
    "session.noAssistantMessages": "No assistant messages found",
    "session.transcriptCopied": "Session transcript copied to clipboard!",
    "session.transcriptCopyFailed": "Failed to copy session transcript",
    "session.exportFailed": "Failed to export session",
    "session.unknownError": "An unknown error has occurred",
    "session.noTextContent": "No text content found in last assistant message",
    "feedback.disabled": "Feedback disabled: telemetry is off",
    "feedback.noMessages": "No assistant messages found",
    "dialog.message.revert": "Revert",
    "dialog.message.revertDesc": "undo messages and file changes",
    "dialog.message.copy": "Copy",
    "dialog.message.copyDesc": "message text to clipboard",
    "dialog.message.fork": "Fork",
    "dialog.message.forkDesc": "create a new session",
    "footer.providersHook": "Connect from 75+ providers to use other models, including Claude, GPT, Gemini etc",
    "permission.patterns": "Patterns",
    "permission.keepRunning": "This keeps the session running despite repeated failures.",
    "error.fatal": "A fatal error occurred!",
    "permission.externalDirectory": "Access external directory {dir}",
    "search.commandsPlaceholder": "Search commands…",
    "search.genericPlaceholder": "Search…",
    "dialog.escHint": "esc — close",
    "dialog.promptPlaceholder": "Enter text",
    "session.exitShellMode": "exit shell mode",
    "session.backgroundProcess": "background process",
    "question.dismiss": "dismiss",
    "permission.shellCommand": "Shell command",
    "permission.startBackgroundProcess": "Start background process",
    "footer.hintCloseCommandInfo": "esc — close",
    "sidebar.context.tokens": "{tokens} tokens",
    "sidebar.context.used": "{percent}% used",
    "balance.title": "Provider balances",
    "balance.hint": "↑/↓ select · Enter details · r refresh · c settings · esc close",
    "balance.autoOff": "auto-refresh is off",
    "balance.loading": "Updating…",
    "balance.notConnected": "not connected",
    "balance.unsupported": "Balance unavailable via API",
    "balance.updated": "updated {ago}",
    "balance.total": "Total available",
    "balance.otherCurrency": "also {amount} {currency}",
    "balance.spentToday": "Spent today",
    "balance.spentWeek": "Spent this week",
    "balance.spentMonth": "Spent this month",
    "balance.mostUsed": "Most used",
    "balance.projected": "About {days} days left",
    "balance.totalSpent": "Total spent: {amount}",
    "balance.tierNormal": "×1 normal",
    "balance.tierPeak": "×2 peak",
    "balance.historyBalance": "Balance, last 7 days",
    "balance.noStats": "Statistics unavailable via API",
    "balance.history": "Spend, last 7 days",
    "balance.noHistory": "History appears after a few days of use",
    "balance.rateLimit": "Limit: {remaining}/{limit} requests per minute",
    "balance.keyLimit": "Key limit remaining: {amount}",
    "balance.freeTier": "free tier",
    "balance.granted": "Granted: {amount}",
    "balance.toppedUp": "Topped up: {amount}",
    "balance.details": "Details",
    "balance.reload": "refresh",
    "balance.settings": "settings",
    "balance.empty": "No providers connected",
    "settings.section.balance": "Balance",
    "settings.field.balanceAuto": "Balance auto-refresh",
    "settings.field.balanceAutoDesc": "Refresh the open balance panel on a timer.",
    "settings.field.balanceMinutes": "Balance refresh interval (min)",
    "settings.field.balanceMinutesDesc": "How often to refresh balances while the panel is open. Default: 5 minutes.",
    "settings.field.balanceWarning": "Balance warning threshold ($)",
    "settings.field.balanceWarningDesc": "Below this value a balance is highlighted yellow.",
    "settings.field.balanceError": "Balance critical threshold ($)",
    "settings.field.balanceErrorDesc": "Below this value a balance is highlighted red.",
    "settings.field.balanceHidden": "Hidden balance providers",
    "settings.field.balanceHiddenDesc": "Comma-separated provider ids to omit from the balance panel.",
    "notification.sessionAborted": "Session aborted",
    "notification.modelStopped": "Model stopped responding",
    "notification.sessionError": "Session error",
    "notification.question": "Question needs input",
    "notification.permissionRequired": "Permission needs input",
    "notification.done": "Session done",
    "status.interrupt": "interrupt",
    "status.interruptAgain": "again to interrupt",
    "status.interruptStopped": "Session stopped",
    "status.interruptFailed": "Failed to stop the session",
    "status.interruptTimeout": "The server did not respond — restart NoCowboy",
    "status.againToExit": "again to exit",
    "status.agents": "agents",
    "status.shell": "Shell",
    "status.stallFirstEvent": "Provider is slow to respond — waiting for first token",
    "status.stallBetweenEvents": "Provider stopped responding",
    "status.stallAborting": "aborting in {seconds}s",
    "status.system": "System:",
    "status.workspace": "Workspace",
    "status.workspaceNew": "(new {type})",
    "status.workspaceCreating": "Creating {type}",
    "status.retryErrorTitle": "Retry Error",
    "status.retryClickExpand": " (click to expand)",
    "status.retryIn": "retrying in {duration} ",
    "status.retryAttempt": "attempt #{attempt}",
    "status.geminiBusy": "gemini is way too hot right now",
    "status.subagent": "Subagent",
    "status.parent": "Parent",
    "status.previous": "Prev",
    "status.next": "Next",
    "status.of": "{index} of {total}",
    "status.ok": "ok",
    "status.processing": "processing…",
    "status.submit": "submit",
    "status.working": "Working…",
    "status.select": "select",
    "status.toggle": "toggle",
    "status.confirm": "confirm",
    "status.loading": "⋯ Loading",
    "status.scope": "scope:",
    "status.tabToggle": "(tab toggle)",
    "status.pageScroll": "pageup/pagedown scroll",
    "status.copy": "copy",
    "status.goHome": "go home",
    "status.queued": "QUEUED",
    "status.force": "[force]",
    "status.initializing": "↳ Initializing…",
    "status.redoHint": "{shortcut} or /redo to restore",
    "status.messagesReverted": "{count} message(s) reverted",
    "status.active": "active",
    "status.inactive": "inactive",
    "status.unknownRoute": "Unknown plugin route: {id}",
    "status.restarting": "restarting",
    "status.restart": "restart",
    "status.global": "global",
    "status.local": "local",
    "status.command": "Command:",
    "status.outputBuffer": "Output Buffer",
    "status.back": "back",
    "status.stop": "stop",
    "status.help": "Help",
    "status.reportIssue": "Please report an issue.",
    "status.copyIssueUrl": "Copy issue URL (exception info pre-filled)",
    "status.viewSubagents": "view subagents",
    "status.interrupted": " · interrupted",
    "status.missingData": "MISSING DATA",
    "status.agentBadge": "agent",
    "status.model": "Model",
    "status.family": "Family",
    "status.released": "Released",
    "status.input": "Input",
    "status.output": "Output",
    "status.cached": "Cached",
    "status.avgCost": "Avg Cost",
    "status.context": "Context",
    "status.completion": "Completion",
    "status.costPerAttempt": "Cost / attempt",
    "status.reasoning": "Reasoning",
    "status.yes": "Yes",
    "status.caps": "Caps",
    "status.errorTitle": "Error",
    "status.errorMessage": "An error occurred. Check the logs for details.",
    "process.stopping": "stopping…",
    "process.restarting": "restarting…",
    "dialog.enterRun": "enter — run",
    "dialog.fileDiff": "File Diff",
    "dialog.commandsHint": "commands",
    "session.shellLabel": "Shell",
    "session.shellTitleWithDir": "{desc} in {dir}",
    "permission.startBackgroundProcessWithDesc": "Start background process: {desc}",
    "session.thinkingPrefix": "Thinking: ",
    "session.thoughtPrefix": "Thought: ",
    "session.thoughtFor": "Thought for ",
    "session.thinkingLabel": "Thinking",
    "suggestion.dismissed": "Dismissed",
    "suggestion.suggesting": "Suggesting next step…",
    "suggestion.suggestedNextStep": "Suggested next step",
    "suggestion.accepted": "Accepted: {label}",
    "filePicker.attachTitle": "Attach file — {dir}",
    "filePicker.filterPlaceholder": "Filter by name",
    "indexing.defaultValue": "default ({value})",
    "indexing.defaultPlaceholder": "Default: {value}",
    "indexing.providerSettings": "{provider} Settings",
    "session.bgList": "List background processes",
    "session.bgLogs": "View background logs: {desc}",
    "session.bgStatus": "Check background process: {desc}",
    "session.bgStop": "Stop background process: {desc}",
    "session.bgRestart": "Restart background process: {desc}",
    "session.bgStart": "Start background process: {desc}",
    "session.bgRunning": "{count} running",
    "permission.patternPrefix": "Pattern: ",
    "permission.queryPrefix": "Query: ",
    "session.createFailedMessage": "Creating a session failed. Open console for more details.",
    "session.chdirFailed": "Failed to change directory to ",
  }

  export function getStrings(lang: string): Strings {
    if (lang.startsWith("ru")) return ru
    return en
  }
}

export class I18nService extends Context.Service<I18nService, { readonly get: (key: I18n.Key) => string }>()(
  "@nocowboy/I18n",
) {
  static readonly layer = Layer.effect(
    I18nService,
    Effect.gen(function* () {
      const cfg = yield* Config.Service
      const config = yield* cfg.get()
      const strings = I18n.getStrings(config.lang ?? "en")

      return I18nService.of({
        get: (key: I18n.Key) => strings[key] ?? `[MISSING: ${key}]`,
      })
    }),
  )
}

/**
 * Phrase translations for strings that are registered as data, not as JSX text:
 * command palette titles, key-binding descriptions, groups and categories.
 *
 * Keeping them keyed by the English source means the ~180 call sites do not
 * each need a dictionary key — the render sites translate once (see `p()`).
 */
export const phrases: Record<string, string> = {
  "Agent": "Агент",
  "Agent cycle": "Цикл агентов",
  "Agent cycle reverse": "Цикл агентов назад",
  "Agent models": "Модели агентов",
  "Attach file": "Прикрепить файл",
  "Audit triage": "Разбор аудита",
  "Autocomplete": "Автодополнение",
  "Automatically show which-key for pending key sequences in overlay mode": "Автопоказ привязок для незавершённых последовательностей",
  "Cancel answer edit": "Отменить правку ответа",
  "Cancel permission rejection": "Отменить отклонение",
  "Cancel workspace restore": "Отменить восстановление",
  "Change the workspace for the session": "Сменить рабочее пространство сессии",
  "Choose workspace": "Выбор рабочего пространства",
  "Clear answer edit": "Очистить правку ответа",
  "Clear prompt": "Очистить промпт",
  "Close dialog": "Закрыть диалог",
  "Close help": "Закрыть помощь",
  "Commands": "Команды",
  "Compact session": "Сжать сессию",
  "Complete autocomplete item": "Завершить автодополнение",
  "Config Warning": "Предупреждение конфига",
  "Confirm alert": "Подтвердить",
  "Confirm dialog selection": "Подтвердить выбор",
  "Confirm permission rejection": "Подтвердить отклонение",
  "Confirm recovery option": "Подтвердить восстановление",
  "Confirm retry option": "Подтвердить повтор",
  "Confirm workspace option": "Подтвердить вариант",
  "Connect provider": "Подключить провайдера",
  "Continue after repeated failures": "Продолжить после повторных сбоев",
  "Copy": "Копировать",
  "Copy last assistant message": "Копировать последний ответ",
  "Copy provider code": "Скопировать код провайдера",
  "Copy session transcript": "Копировать транскрипт сессии",
  "Debug": "Отладка",
  "Default": "По умолчанию",
  "Delete broken session": "Удалить сломанную сессию",
  "Delete workspace": "Удалить рабочее пространство",
  "Dialog": "Диалог",
  "Exit application": "Выйти из приложения",
  "Exit shell mode": "Выйти из режима оболочки",
  "Export session transcript": "Экспорт транскрипта сессии",
  "Failed to delete session": "Не удалось удалить сессию",
  "Failed to delete workspace": "Не удалось удалить рабочее пространство",
  "Favorite": "В избранное",
  "Favorite cycle": "Цикл избранного",
  "Favorite cycle reverse": "Цикл избранного назад",
  "First item": "Первый пункт",
  "First key binding": "Первая привязка",
  "First message": "Первое сообщение",
  "Fork": "Форк",
  "Fork session": "Форк сессии",
  "Full session": "Вся сессия",
  "Go to child session": "К дочерней сессии",
  "Go to parent session": "К родительской сессии",
  "Half page down": "Полстраницы вниз",
  "Half page up": "Полстраницы вверх",
  "Help": "Помощь",
  "Hide autocomplete": "Скрыть автодополнение",
  "Install plugin": "Установить плагин",
  "Interrupt session": "Прервать сессию",
  "Jump to last user message": "К последнему сообщению пользователя",
  "Jump to message": "К сообщению",
  "Jump to the first which-key binding": "К первой привязке",
  "Jump to the last which-key binding": "К последней привязке",
  "Last item": "Последний пункт",
  "Last key binding": "Последняя привязка",
  "Last message": "Последнее сообщение",
  "Line down": "Строка вниз",
  "Line up": "Строка вверх",
  "Loading orgs...": "Загрузка организаций…",
  "Model cycle": "Цикл моделей",
  "Model cycle reverse": "Цикл моделей назад",
  "Network": "Сеть",
  "New session": "Новая сессия",
  "New workspace": "Новое рабочее пространство",
  "Next answer": "Следующий ответ",
  "Next autocomplete item": "Следующее автодополнение",
  "Next child session": "Следующая дочерняя сессия",
  "Next dialog option": "Следующий пункт диалога",
  "Next export option": "Следующий пункт экспорта",
  "Next item": "Следующий пункт",
  "Next key binding group": "Следующая группа привязок",
  "Next message": "Следующее сообщение",
  "Next permission option": "Следующий вариант разрешения",
  "Next prompt history": "Следующая история промптов",
  "Next question": "Следующий вопрос",
  "Next retry option": "Следующий вариант повтора",
  "Next session": "Следующая сессия",
  "Next tab": "Следующая вкладка",
  "No orgs found": "Организации не найдены",
  "None": "Нет",
  "Open": "Открыть",
  "Open docs": "Открыть документацию",
  "Open editor": "Открыть редактор",
  "Open selected session": "Открыть выбранную сессию",
  "Other": "Другое",
  "Page down": "Страница вниз",
  "Page key bindings down": "Группа привязок вниз",
  "Page key bindings up": "Группа привязок вверх",
  "Page the which-key panel down": "Панель привязок на страницу вниз",
  "Page the which-key panel up": "Панель привязок на страницу вверх",
  "Page up": "Страница вверх",
  "Paste": "Вставить",
  "Permission": "Разрешения",
  "Plugins": "Плагины",
  "Popular providers": "Популярные провайдеры",
  "Previous answer": "Предыдущий ответ",
  "Previous autocomplete item": "Предыдущее автодополнение",
  "Previous child session": "Предыдущая дочерняя сессия",
  "Previous dialog option": "Предыдущий пункт диалога",
  "Previous item": "Предыдущий пункт",
  "Previous key binding group": "Предыдущая группа привязок",
  "Previous message": "Предыдущее сообщение",
  "Previous permission option": "Предыдущий вариант разрешения",
  "Previous prompt history": "Предыдущая история промптов",
  "Previous question": "Предыдущий вопрос",
  "Previous retry option": "Предыдущий вариант повтора",
  "Previous session": "Предыдущая сессия",
  "Previous tab": "Предыдущая вкладка",
  "Prompt": "Промпт",
  "Provider": "Провайдер",
  "Providers": "Провайдеры",
  "Question": "Вопрос",
  "Rate last assistant message helpful": "Оценить последний ответ как полезный",
  "Rate last assistant message not helpful": "Оценить последний ответ как бесполезный",
  "Redo": "Повторить",
  "Reject question": "Отклонить вопрос",
  "Remove editor context": "Убрать контекст редактора",
  "Rename session": "Переименовать сессию",
  "Restore broken session": "Восстановить сломанную сессию",
  "Restore to new workspace": "Восстановить в новое рабочее пространство",
  "Restore workspace": "Восстановить рабочее пространство",
  "Resume now": "Продолжить сейчас",
  "Revert": "Откатить",
  "Scroll key bindings down": "Привязки вниз",
  "Scroll key bindings up": "Привязки вверх",
  "Scroll the which-key panel down": "Панель привязок вниз",
  "Scroll the which-key panel up": "Панель привязок вверх",
  "Select answer": "Выбрать ответ",
  "Select autocomplete item": "Выбрать автодополнение",
  "Select permission option": "Выбрать вариант разрешения",
  "Session": "Сессия",
  "Shell mode": "Режим оболочки",
  "Show key bindings": "Показать привязки",
  "Show the next which-key group": "Показать следующую группу",
  "Show the previous which-key group": "Показать предыдущую группу",
  "Sidebar": "Сайдбар",
  "Skills": "Навыки",
  "Stash list": "Список отложенного",
  "Stash pop": "Достать из отложенного",
  "Stash prompt": "Отложить промпт",
  "Stop turn": "Остановить ход",
  "Stop the run now": "Остановить выполнение сейчас",
  "Run stopped": "Выполнение остановлено",
  "Finish the roadmap (unattended)": "Довести роадмап до конца (без участия)",
  "Generate the roadmap from the backlog": "Сгенерировать роадмап из бэклога",
  "Add backlog files to the roadmap": "Добавить файлы бэклога в роадмап",
  "Commit clean — stage all, generate a message, commit": "Коммит начисто — добавить всё, сгенерировать сообщение, закоммитить",
  "Committed — see the chat for the SHA": "Закоммичено — SHA в чате",
  "Backlog checked — see the chat for what was added": "Бэклог проверен — что добавлено, в чате",
  "Working tree is clean": "Рабочее дерево чистое",
  "Wait for the current turn": "Дождитесь завершения текущего хода",
  "No backlog files — add .md files to docs/backlog": "В бэклоге нет файлов — добавьте .md в docs/backlog",
  "No unfinished roadmap features in docs/roadmap.json": "В docs/roadmap.json нет незавершённых фич",
  "Stopping…": "Останавливаю…",
  "Resume the run": "Продолжить прогон",
  "Resume the roadmap run": "Продолжить прогон роадмапа",
  "Resume the autopilot run": "Продолжить автопилот",
  "Run resumed": "Прогон продолжен",
  "Submit answer": "Отправить ответ",
  "Submit answer edit": "Отправить правку ответа",
  "Submit prompt": "Отправить промпт",
  "Suggested": "Рекомендуемые",
  "Suspend terminal": "Свернуть терминал",
  "Switch agent": "Сменить агента",
  "Switch model": "Сменить модель",
  "Switch model variant": "Сменить вариант модели",
  "Switch org": "Сменить организацию",
  "Switch session": "Сменить сессию",
  "Switch theme": "Сменить тему",
  "Switch which-key between dock and overlay mode": "Переключить режим панели привязок",
  "System": "Система",
  "Toggle MCPs": "Показать/скрыть MCP",
  "Toggle console": "Показать/скрыть консоль",
  "Toggle debug panel": "Показать/скрыть отладку",
  "Toggle export option": "Переключить пункт экспорта",
  "Toggle key bindings layout": "Переключить раскладку привязок",
  "Toggle pending key preview": "Показать/скрыть предпросмотр клавиш",
  "Toggle permission fullscreen": "Полноэкранное разрешение",
  "Toggle session scrollbar": "Показать/скрыть полосу прокрутки",
  "Toggle sidebar": "Показать/скрыть сайдбар",
  "Toggle which-key overlay": "Показать/скрыть панель привязок",
  "Undo previous message": "Отменить последнее сообщение",
  "Unshare session": "Отменить доступ к сессии",
  "Update Failed": "Обновление не удалось",
  "Variant cycle": "Цикл вариантов",
  "View all workspaces": "Все рабочие пространства",
  "View diff": "Показать diff",
  "View status": "Статус",
  "View v2 session messages": "Сообщения v2",
  "Warp": "Warp",
  "Write heap snapshot": "Снимок памяти",
  "YOLO on — click to restore permission prompts": "YOLO включён — нажмите, чтобы вернуть запросы разрешений",
  "YOLO off — click to stop asking for permission": "YOLO выключен — нажмите, чтобы отключить запросы разрешений",
  "Attach a file — image or text": "Прикрепить файл — изображение или текст",
  "Paste from the clipboard — image or text": "Вставить из буфера — изображение или текст",
  "Record voice input — click to start": "Записать голос — нажмите, чтобы начать",
  "Stop recording and transcribe": "Остановить запись и расшифровать",
  "Transcribing voice input…": "Расшифровка голоса…",
  "Clear the prompt": "Очистить промпт",
  "Send the message": "Отправить сообщение",
  // Palette titles, categories and footer hints that were still English.
  "Autopilot — arm/pause the current goal": "Автопилот — включить/пауза текущей цели",
  "Run the full audit": "Запустить полный аудит",
  "Background processes": "Фоновые процессы",
  "Back": "Назад",
  "Choose from all workspaces": "Выбрать из всех рабочих пространств",
  "Copy share link": "Скопировать ссылку доступа",
  "Custom provider": "Свой провайдер",
  "Delete the workspace and all sessions attached to it.": "Удалить рабочее пространство и все привязанные сессии.",
  "Developer tool-call statistics": "Статистика вызовов инструментов",
  "Disable animations": "Выключить анимации",
  "Disable code concealment": "Выключить скрытие кода",
  "Disable diff wrapping": "Выключить перенос diff",
  "Disable file context": "Выключить контекст файлов",
  "Disable paste summary": "Выключить сводку вставки",
  "Disable terminal title": "Выключить заголовок терминала",
  "Enable animations": "Включить анимации",
  "Enable code concealment": "Включить скрытие кода",
  "Enable diff wrapping": "Включить перенос diff",
  "Enable file context": "Включить контекст файлов",
  "Enable paste summary": "Включить сводку вставки",
  "Enable terminal title": "Включить заголовок терминала",
  "Failed to restart process": "Не удалось перезапустить процесс",
  "Failed to stop process": "Не удалось остановить процесс",
  "Hide generic tool output": "Скрыть общий вывод инструментов",
  "Hide sidebar": "Скрыть сайдбар",
  "Hide timestamps": "Скрыть время",
  "Hide tips": "Скрыть подсказки",
  "Hide tool details": "Скрыть детали инструментов",
  "List and manage tracked background processes": "Список фоновых процессов и управление ими",
  "Lock theme mode": "Зафиксировать режим темы",
  "NoCowboy": "NoCowboy",
  "Popular": "Популярные",
  "Process": "Процесс",
  "Restart process": "Перезапустить процесс",
  "Scroll down": "Прокрутить вниз",
  "Scroll up": "Прокрутить вверх",
  "Share session": "Поделиться сессией",
  "Show generic tool output": "Показать общий вывод инструментов",
  "Show sidebar": "Показать сайдбар",
  "Show timestamps": "Показать время",
  "Show tips": "Показать подсказки",
  "Show tool details": "Показать детали инструментов",
  "Stop process": "Остановить процесс",
  "Switch to dark mode": "Переключить на тёмную тему",
  "Switch to light mode": "Переключить на светлую тему",
  "Try to restore this session into a new workspace.": "Попробовать восстановить сессию в новом рабочем пространстве.",
  "Unlock theme mode": "Снять фиксацию темы",
  "Use the local project": "Использовать локальный проект",
  "View all providers": "Все провайдеры",
  // Footer action titles (rendered next to the key binding).
  "delete": "удалить",
  "install": "установить",
  "pin/unpin": "закрепить/открепить",
  "rename": "переименовать",
  "restart": "перезапустить",
  "start": "запустить",
  "start/stop": "запуск/остановка",
  "stop": "остановить",
  "switch": "сменить",
  "toggle": "переключить",
  "Clear editor context": "Очистить контекст редактора",
  "Clear input field": "Очистить поле ввода",
  "Compact the session": "Сжать сессию",
  "Copy message": "Копировать сообщение",
  "Create a new session": "Создать новую сессию",
  "Cycle model variants": "Цикл вариантов модели",
  "Delete line in input": "Удалить строку во вводе",
  "Delete session": "Удалить сессию",
  "Delete stash entry": "Удалить из отложенного",
  "Delete to end of line in input": "Удалить до конца строки",
  "Delete to start of line in input": "Удалить до начала строки",
  "Backspace in input": "Удалить символ",
  "Delete character in input": "Удалить символ",
  "Delete word backward in input": "Удалить слово назад",
  "Delete word forward in input": "Удалить слово вперёд",
  "Export session to editor": "Экспортировать сессию в редактор",
  "Fork session from message": "Форк сессии от сообщения",
  "Go to first child session": "К первой дочерней сессии",
  "Go to next child session": "К следующей дочерней сессии",
  "Go to previous child session": "К предыдущей дочерней сессии",
  "Install plugin from plugin dialog": "Установить плагин из диалога",
  "Interrupt current session": "Прервать текущую сессию",
  "Jump to first which-key binding": "К первой привязке",
  "Jump to last which-key binding": "К последней привязке",
  "Leader key for keybind combinations": "Лидер-клавиша для комбинаций",
  "List agents": "Список агентов",
  "List all sessions": "Все сессии",
  "List available commands": "Список команд",
  "List available models": "Список моделей",
  "List available themes": "Список тем",
  "List MCP servers": "Список MCP-серверов",
  "List model variants": "Список вариантов модели",
  "List stashed prompts": "Список отложенных промптов",
  "Lock or unlock theme mode": "Зафиксировать/снять фиксацию темы",
  "Move cursor down in input": "Курсор вниз",
  "Move cursor up in input": "Курсор вверх",
  "Move cursor left in input": "Курсор влево",
  "Move cursor right in input": "Курсор вправо",
  "Move down one page in dialog": "На страницу вниз в диалоге",
  "Move to end of buffer in input": "В конец буфера",
  "Move to end of line in input": "В конец строки",
  "Move to end of visual line in input": "В конец визуальной строки",
  "Move to first dialog item": "К первому пункту диалога",
  "Move to last dialog item": "К последнему пункту диалога",
  "Move to start of buffer in input": "В начало буфера",
  "Move to start of line in input": "В начало строки",
  "Move to start of visual line in input": "В начало визуальной строки",
  "Move up one page in dialog": "На страницу вверх в диалоге",
  "Move word backward in input": "Слово назад",
  "Move word forward in input": "Слово вперёд",
  "Navigate to last user message": "К последнему сообщению пользователя",
  "Navigate to next message": "К следующему сообщению",
  "Navigate to previous message": "К предыдущему сообщению",
  "Next agent": "Следующий агент",
  "Next favorite model": "Следующая избранная модель",
  "Next history item": "Следующий элемент истории",
  "Next recently used model": "Следующая недавняя модель",
  "Open documentation": "Открыть документацию",
  "Open external editor": "Открыть внешний редактор",
  "Open help dialog": "Открыть справку",
  "Open plugin manager dialog": "Открыть менеджер плагинов",
  "Open provider list from model dialog": "Провайдеры из диалога моделей",
  "Open skill selector": "Выбор навыка",
  "Page which-key down": "Панель привязок вниз",
  "Page which-key up": "Панель привязок вверх",
  "Pin or unpin session in the session list": "Закрепить/открепить сессию",
  "Pop stashed prompt": "Достать отложенный промпт",
  "Previous agent": "Предыдущий агент",
  "Previous favorite model": "Предыдущая избранная модель",
  "Previous history item": "Предыдущий элемент истории",
  "Previous recently used model": "Предыдущая недавняя модель",
  "Redo in input": "Повторить ввод",
  "Redo message": "Повторить сообщение",
  "Scroll messages down by half page": "Сообщения на полстраницы вниз",
  "Scroll messages down by one line": "Сообщения на строку вниз",
  "Scroll messages up by half page": "Сообщения на полстраницы вверх",
  "Scroll messages up by one line": "Сообщения на строку вверх",
  "Select all in input": "Выделить всё",
  "Select down in input": "Выделить вниз",
  "Select left in input": "Выделить влево",
  "Select right in input": "Выделить вправо",
  "Select to end of buffer in input": "Выделить до конца буфера",
  "Select to end of line in input": "Выделить до конца строки",
  "Select to end of visual line in input": "Выделить до конца визуальной строки",
  "Select to start of buffer in input": "Выделить до начала буфера",
  "Select to start of line in input": "Выделить до начала строки",
  "Select to start of visual line in input": "Выделить до начала визуальной строки",
  "Select up in input": "Выделить вверх",
  "Select word backward in input": "Выделить слово назад",
  "Select word forward in input": "Выделить слово вперёд",
  "Set workspace": "Задать рабочее пространство",
  "Share current session": "Поделиться текущей сессией",
  "Show session timeline": "Показать таймлайн сессии",
  "Start MCP server process in MCP dialog": "Запустить MCP-сервер",
  "Start or stop MCP in MCP dialog": "Запустить/остановить MCP",
  "Stop MCP server process in MCP dialog": "Остановить MCP-сервер",
  "Submit input": "Отправить ввод",
  "Submit selected dialog item": "Подтвердить выбранный пункт",
  "Switch between light and dark theme mode": "Переключить светлую/тёмную тему",
  "Switch console organization": "Сменить организацию",
  "Switch to session in quick slot 1": "Сессия в слоте 1",
  "Switch to session in quick slot 2": "Сессия в слоте 2",
  "Switch to session in quick slot 3": "Сессия в слоте 3",
  "Switch to session in quick slot 4": "Сессия в слоте 4",
  "Switch to session in quick slot 5": "Сессия в слоте 5",
  "Switch to session in quick slot 6": "Сессия в слоте 6",
  "Switch to session in quick slot 7": "Сессия в слоте 7",
  "Switch to session in quick slot 8": "Сессия в слоте 8",
  "Switch to session in quick slot 9": "Сессия в слоте 9",
  "Switch which-key layout": "Переключить раскладку привязок",
  "Toggle animations": "Переключить анимации",
  "Toggle code block concealment in messages": "Показать/скрыть скрытие кода",
  "Toggle diff wrapping": "Переключить перенос diff",
  "Toggle file context": "Переключить контекст файлов",
  "Toggle generic tool output": "Показать/скрыть общий вывод",
  "Toggle message timestamps": "Показать/скрыть время сообщений",
  "Toggle model favorite status": "Переключить избранное у модели",
  "Toggle news on home screen": "Показать/скрыть новости на главной",
  "Toggle paste summary": "Переключить сводку вставки",
  "Toggle permission prompt fullscreen": "Полноэкранный запрос разрешения",
  "Toggle plugin": "Переключить плагин",
  "Toggle session directory filtering": "Переключить фильтр по каталогу",
  "Toggle terminal title": "Переключить заголовок терминала",
  "Toggle thinking blocks visibility": "Показать/скрыть блоки рассуждений",
  "Toggle tips on home screen": "Показать/скрыть подсказки на главной",
  "Toggle tool details visibility": "Показать/скрыть детали инструментов",
  "Toggle which-key panel": "Показать/скрыть панель привязок",
  "Toggle which-key pending preview": "Показать/скрыть предпросмотр клавиш",
  "Undo in input": "Отменить ввод",
  "Undo message": "Отменить сообщение",
  "Unshare current session": "Отменить доступ к текущей сессии",
  "API Key": "API-ключ",
  "API key": "API-ключ",
  "AWS Profile": "Профиль AWS",
  "AWS Region": "Регион AWS",
  "Attention notification and sound settings": "Уведомления и звук",
  "Autopilot toggled": "Автопилот переключён",
  "Background Process": "Фоновый процесс",
  "Backlog import": "Импорт бэклога",
  "Base URL": "Базовый URL",
  "Click to collapse": "Нажмите, чтобы свернуть",
  "Click to expand": "Нажмите, чтобы развернуть",
  "Code Indexing Error": "Ошибка индексации кода",
  "Configuration Scope": "Область конфигурации",
  "Confirm Redo": "Подтвердить повтор",
  "Connect a provider to send prompts": "Подключите провайдера, чтобы отправлять промпты",
  "Connect a provider": "Подключите провайдера",
  "Create a plugin to prevent NoCowboy from reading sensitive files": "Плагин, запрещающий читать чувствительные файлы",
  "Create a plugin to prevent OpenCode from reading sensitive files": "Плагин, запрещающий читать чувствительные файлы",
  "Creating workspace failed": "Не удалось создать рабочее пространство",
  "Failed to refresh MCP status: no data returned": "Не удалось обновить статус MCP: нет данных",
  "Data may be used for training": "Данные могут использоваться для обучения",
  "Define custom formatter commands with file extensions in config": "Свои команды форматирования по расширениям в конфиге",
  "Disable auto-approve mode": "Выключить авто-подтверждение",
  "Enable auto-approve mode": "Включить авто-подтверждение",
  "Enable session directory filtering": "Включить фильтр по каталогу",
  "Disable session directory filtering": "Выключить фильтр по каталогу",
  "Drag and drop images or PDFs into the terminal to add them as context": "Перетащите изображения или PDF в терминал, чтобы добавить контекст",
  "Embedding Batch Size": "Размер пакета эмбеддингов",
  "Embedding Model": "Модель эмбеддингов",
  "Embedding Provider": "Провайдер эмбеддингов",
  "Enter model ID": "Введите ID модели",
  "Expand thinking": "Развернуть рассуждения",
  "Collapse thinking": "Свернуть рассуждения",
  "Failed to load TUI plugins": "Не удалось загрузить TUI-плагины",
  "Failed to load workspace adapters": "Не удалось загрузить адаптеры рабочих пространств",
  "Failed to save indexing config": "Не удалось сохранить конфигурацию индексации",
  "Filter by name": "Фильтр по имени",
  "Fix a TODO in the codebase": "Исправить TODO в коде",
  "Fix broken tests": "Починить сломанные тесты",
  "In Progress": "В работе",
  "Indexing Configuration": "Конфигурация индексации",
  "Indexing Scope": "Область индексации",
  "Indexing config saved": "Конфигурация индексации сохранена",
  "Insert newline in input": "Вставить перевод строки",
  "Kind: git repository": "Тип: git-репозиторий",
  "Kind: local directory": "Тип: локальный каталог",
  "LSPs are disabled": "LSP отключены",
  "LSPs will activate as files are read": "LSP включатся по мере чтения файлов",
  "Leave empty for auto-detection": "Оставьте пустым для автоопределения",
  "May train": "Может обучаться",
  "Network connection needs input": "Требуется ввод для сети",
  "No file changes in this session": "В этой сессии нет изменений файлов",
  "No provider selected": "Провайдер не выбран",
  "No run started": "Прогон не запущен",
  "No supported models available": "Нет доступных поддерживаемых моделей",
  "NoCowboy Embedding Model": "Модель эмбеддингов NoCowboy",
  "NoCowboy embedding model resource changed": "Набор моделей эмбеддингов NoCowboy изменился",
  "Optional API key": "Необязательный API-ключ",
  "Optional for localhost": "Необязательно для localhost",
  "Override global tool settings per agent configuration": "Переопределить глобальные настройки инструментов для агента",
  "Paste from clipboard": "Вставить из буфера",
  "Permission needs input": "Требуется разрешение",
  "Plugin package name is required": "Требуется имя пакета плагина",
  "Prompt actions": "Действия промпта",
  "Previous action": "Предыдущее действие",
  "Next action": "Следующее действие",
  "Run the focused action": "Выполнить выбранное действие",
  "Close the action bar": "Закрыть панель действий",
  "Provider id": "ID провайдера",
  "Question needs input": "Требуется ответ на вопрос",
  "Retry Error": "Ошибка повтора",
  "Scanner Max Batch Retries": "Повторы пакетов сканера",
  "Search Max Results": "Максимум результатов поиска",
  "Search Min Score": "Минимальный балл поиска",
  "Session done": "Сессия завершена",
  "Specific Provider": "Конкретный провайдер",
  "Stored in the user config directory": "Хранится в каталоге конфигурации пользователя",
  "Suggestion needs input": "Требуется решение по предложению",
  "The current session was deleted": "Текущая сессия удалена",
  "Themes support dark/light variants for both modes": "Темы поддерживают тёмный и светлый варианты",
  "Toggle username display in chat via the command palette": "Показать/скрыть имя пользователя в чате",
  "Tool definitions can invoke scripts written in Python, Go, etc": "Инструменты могут вызывать скрипты на Python, Go и др.",
  "Tuning Parameters": "Параметры настройки",
  "Type your own answer": "Свой ответ",
  "Unable to Warp Session": "Не удалось перенести сессию",
  "Update Complete": "Обновление завершено",
  "Update failed": "Обновление не удалось",
  "Use numeric xterm color codes 0-255 in custom theme JSON": "Числовые коды xterm 0-255 в JSON темы",
  "Use plugins to send OS notifications when sessions complete": "Плагины для системных уведомлений о завершении",
  "Vector Dimension": "Размерность вектора",
  "Vector Store": "Векторное хранилище",
  "YOLO mode off — permission prompts restored": "YOLO выключен — запросы разрешений восстановлены",
  "YOLO mode on — all permission prompts are suppressed": "YOLO включён — все запросы разрешений подавлены",
  "Exit the application": "Выйти из приложения",
  "List background processes": "Фоновые процессы",
  "Move to next autocomplete item": "К следующему автодополнению",
  "Move to next dialog item": "К следующему пункту диалога",
  "Move to previous autocomplete item": "К предыдущему автодополнению",
  "Move to previous dialog item": "К предыдущему пункту диалога",
  "Navigate to first message": "К первому сообщению",
  "Navigate to last message": "К последнему сообщению",
  "Next which-key group": "Следующая группа привязок",
  "Previous which-key group": "Предыдущая группа привязок",
  "Scroll messages down by one page": "Сообщения на страницу вниз",
  "Scroll messages up by one page": "Сообщения на страницу вверх",
  "Scroll which-key down": "Панель привязок вниз",
  "Scroll which-key up": "Панель привязок вверх",
  "TUI keybinding overrides": "Переопределения клавиш TUI",
  "Global": "Глобально",
  "Project": "Проект",
  "Indexing": "Индексация",
  "Advanced": "Дополнительно",
  "Embedding": "Эмбеддинги",
  "Stored in this repo's .nocowboy config": "Хранится в .nocowboy этого репозитория",
  "Indexing Memory Ceiling (MiB, 0 = auto)": "Потолок памяти индексации (МиБ, 0 = авто)",
  "Indexing Free Headroom (MiB)": "Свободный запас памяти (МиБ)",
  "Background Processes (current session)": "Фоновые процессы (текущая сессия)",
  "Background Processes (all sessions)": "Фоновые процессы (все сессии)",
  "Provider balances": "Балансы провайдеров",
  "Directories": "Каталоги",
  "Files": "Файлы",
}

/** Translate a registered phrase for the given language (identity when unknown). */
export function translatePhrase(text: string, lang: string): string {
  if (!lang.startsWith("ru")) return text
  return phrases[text] ?? text
}
