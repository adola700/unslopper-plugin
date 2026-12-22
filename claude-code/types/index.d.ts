// State contract for the Claude Code Unslopper plugin (Brief / Clean only).

export type UnslopMode = 'brief' | 'clean'
export type ModePref = 'auto' | UnslopMode

export type UnslopSettings = {
  enabled: boolean
  mode: ModePref
  minWords: number
  cleanAboveWords: number
  checkpointEvery: number
  serverUrl: string
}

export type UnslopEntry = {
  mode: UnslopMode
  loading: boolean
  brief?: string
  clean?: string
  updatedAt: number
}

export type UnslopState = {
  settings: UnslopSettings
  entries: Record<string, UnslopEntry>
  lastKey: string
  lastRaw: string
  checkpoint: { steps: number; text: string } | null
}

declare module 'claude-code' {
  interface PluginState {
    unslopper: { state: UnslopState }
  }
}
