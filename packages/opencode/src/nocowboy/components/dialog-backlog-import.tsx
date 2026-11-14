import type { DialogContext } from "@tui/ui/dialog"
import { DialogSelect, type DialogSelectOption } from "@tui/ui/dialog-select"
import { t } from "@tui/context/i18n"
import type { BacklogImportScope } from "@/nocowboy/roadmap/backlog-scope"
import { backlogImportChoices, choiceScope, type BacklogListing } from "./workspace-actions"

/**
 * Ask WHICH part of `docs/backlog/` to import before touching the roadmap.
 *
 * The inbox may hold loose idea files and several release folders
 * (`docs/backlog/1.12.0/`). Importing "everything" for a human who only meant
 * one release silently plans the wrong work, so the button always opens this
 * menu and the chosen scope is passed to the server together with the approval
 * this dialog mints. A listing with nothing importable is a dismissal, never an
 * implicit "all".
 */
export function openBacklogImportDialog(input: {
  dialog: DialogContext
  listing: BacklogListing
  onSelect: (scope: BacklogImportScope) => void
  /** Esc / click-outside: the caller must not launch the import. */
  onDismiss?: () => void
}): void {
  const choices = backlogImportChoices(input.listing)
  if (choices.length === 0) {
    // Nothing to import: this must not silently become "import everything" —
    // the listing could be stale, and a human never chose "all".
    input.onDismiss?.()
    return
  }

  const options: DialogSelectOption<BacklogImportScope>[] = choices.map((choice) => {
    switch (choice.kind) {
      case "all":
        return {
          title: t("backlog.optionAll", { files: choice.files, folders: choice.folders }),
          value: choiceScope(choice),
        }
      case "files":
        return {
          title: t("backlog.optionFiles", { files: choice.files }),
          value: choiceScope(choice),
        }
      case "dir":
        return {
          title: t("backlog.optionFolder", { name: choice.name, files: choice.files }),
          value: choiceScope(choice),
        }
    }
  })

  input.dialog.replace(
    () => (
      <DialogSelect
        title={t("backlog.importTitle")}
        placeholder={t("backlog.importPlaceholder")}
        options={options}
        onSelect={(option) => {
          input.onSelect(option.value)
          input.dialog.clear()
        }}
      />
    ),
    () => input.onDismiss?.(),
  )
}
