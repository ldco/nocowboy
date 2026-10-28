/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_WOL_AGENT_URL?: string
  readonly VITE_WOL_AGENT_TOKEN?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
