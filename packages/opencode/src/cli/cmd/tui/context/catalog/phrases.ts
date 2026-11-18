// Data-registered phrases: command titles, key-binding descriptions, groups.
//
// Keyed by the English source so the ~180 call sites do not each need a
// dictionary key — render sites translate once through `translatePhrase`.
import { phrasesAI } from "./phrases/a-i"
import { phrasesJR } from "./phrases/j-r"
import { phrasesSZ } from "./phrases/s-z"

export const phrases: Record<string, string> = { ...phrasesAI, ...phrasesJR, ...phrasesSZ }
