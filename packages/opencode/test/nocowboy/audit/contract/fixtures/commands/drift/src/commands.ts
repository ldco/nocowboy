import { HelloCommand } from "./cli/cmd/hello"
// @ts-expect-error fixture: the module is intentionally absent; the contract audit must catch it.
import { MissingCommand } from "./cli/cmd/missing"

export const commands = [HelloCommand, MissingCommand]
