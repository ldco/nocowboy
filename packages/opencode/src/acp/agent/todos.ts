import { Todo } from "@/session/todo"
import { Schema } from "effect"

/** The todo list a `todowrite` call produced, decoded from its JSON output. */
export const decodeTodos = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Array(Todo.Info)))
