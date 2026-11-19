/**
 * Message parts: the public entry point. The renderers live in `./message-part/`
 * by responsibility; importing this module also registers every part type and
 * tool renderer, exactly as the single-file version did.
 */

export type {
  MessageProps,
  SessionAction,
  UserActions,
  MessagePartProps,
  PartComponent,
  ToolProps,
  ToolComponent,
} from "./message-part/types"
export type { ToolInfo } from "./message-part/tool-info"
export { PART_MAPPING, registerPartComponent, registerTool, getTool, ToolRegistry } from "./message-part/registry"
export { getToolInfo } from "./message-part/tool-info"
export { AssistantParts } from "./message-part/assistant-parts"
export { AssistantMessageDisplay } from "./message-part/assistant"
export { UserMessageDisplay } from "./message-part/user"
export { MessageDivider } from "./message-part/parts"
export { Message } from "./message-part/message"
export { Part } from "./message-part/part"

// Side-effect imports: each tool module registers itself in `ToolRegistry`, and
// `parts` / `part-tool` fill `PART_MAPPING`.
import "./message-part/parts"
import "./message-part/part-tool"
import "./message-part/tools/files"
import "./message-part/tools/shell"
import "./message-part/tools/web"
import "./message-part/tools/edit"
import "./message-part/tools/write"
import "./message-part/tools/apply-patch"
import "./message-part/tools/task"
import "./message-part/tools/other"
