// @ts-nocheck fixture: the @/ alias is resolved by the audit, not by this test's tsconfig.
import { HelloCommand } from "@/nocowboy/cli/cmd/hello"
import { MissingCommand } from "@/nocowboy/cli/cmd/missing"

export const commands = [HelloCommand, MissingCommand]
