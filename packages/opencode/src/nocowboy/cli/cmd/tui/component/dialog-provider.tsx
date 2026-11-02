import { DialogSelect } from "@tui/ui/dialog-select"
import { useDialog } from "@tui/ui/dialog"
import { t } from "@tui/context/i18n"
import { DialogModel } from "./dialog-model"
import { createDialogProviderOptions } from "./dialog-provider-options"

export { normalizeCustomProviderID, providerOptions } from "./dialog-provider-options"

export function DialogProvider() {
  const dialog = useDialog()
  const openModel = (providerID: string) => dialog.replace(() => <DialogModel providerID={providerID} />)
  const options = createDialogProviderOptions(openModel)
  return <DialogSelect title={t("provider.connect")} options={options()} />
}
