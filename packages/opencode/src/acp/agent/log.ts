import * as Log from "@nocowboy/core/util/log"

/** The ACP bridge logs under one service name, whichever module emits the line. */
export const log = Log.create({ service: "acp-agent" })
