// Unslopper v9.2 plugin for Claude Code (Brief / Clean only — no Full mode).
//
// Sections:
//   1. Prompt & defaults
//   2. State & settings helpers
//   3. Local llama-server client (fails open silently if offline)
//   4. Inline monochrome card renderer (blue left bar only, white bold text)
//   5. Hooks: session.start, /unslop command, turn.start/step/complete, ui.render

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { ModePref, UnslopEntry, UnslopMode, UnslopSettings, UnslopState } from '../types'

// ---------- 1. Prompt & defaults ----------

const SETTINGS_KEY = 'unslopper.settings.v1'
const MAX_ENTRIES = 24
const MAX_INPUT_CHARS = 24_000

const SYSTEM_PROMPT = `You are Unslopper, a precision human editor that turns bloated, jargon-heavy, or cluttered AI text into effortless, natural human writing.
Strictly obey the 2-dial header \`[mode=... | format=...]\`.

Rules:
1. Universal Clarity (ALL modes):
   - Always replace stiff, pretentious, or AI-slop words (like "rudimentary", "ruthless", "paradigm", "facilitate", "utilize", "mitigate", "delve") with plain everyday words.
   - Always unpack compressed agent shorthand, bracketed spec dumps, and arrow notation into clear English — never copy dense shorthand verbatim.
   - Never output markdown tables, \`###\` header walls, \`**Bold:**\` bullet lead-ins, \`TL;DR:\` footers, or emojis.
   - Never invent facts, numbers, or claims not supported by the source.
2. Mode (ALWAYS cover the ENTIRE input start-to-finish, scaling naturally with unique non-spam content):
   - \`mode=brief\`: Ultra-short bottom line (2-4 crisp sentences, ~40-85w even on long multi-section docs) synthesizing ALL major sections into ONLY the core decisions, root causes, and next steps. Drop numbers, pod IDs, role tags, background, and footnotes.
   - \`mode=clean\`: Crisp everyday summary scaling gently with document size (~100-160w on short inputs, ~220-420w on long 1,000-3,000w multi-section docs): keep the main points, key caveats, and headline numbers from EVERY major section while dropping minor specs, status chatter, and fluff.
3. Format:
   - \`format=auto\`: First output a single layout tag on line 1 — \`<fmt:prose>\`, \`<fmt:mixed>\`, \`<fmt:bullets>\`, or \`<fmt:flowchart>\` — then write the rewrite on the next line.
     * \`<fmt:prose>\`: Smooth flowing paragraphs (best for conceptual explanations, brief flashcards, long human essays, or ELI5 teaching).
     * \`<fmt:mixed>\`: 1-2 crisp prose sentences for the main takeaway, followed by either a compact Mermaid flowchart (for multi-step architectures/pipelines) OR clean plain \`- \` bullets (for discrete fixes/tradeoffs/results).
     * \`<fmt:bullets>\`: Clean plain \`- \` list (best for checklists or parallel items).
     * \`<fmt:flowchart>\`: Clean fenced \`\`\`mermaid flowchart TD/LR diagram with quoted node labels + 1-sentence caption (best for pure flows or decision trees).
4. Output ONLY the rewritten text (with the single \`<fmt:...>\` line ONLY when \`format=auto\`) — zero preamble or commentary.`

const DEFAULT_SETTINGS: UnslopSettings = {
  enabled: true,
  mode: 'auto',
  minWords: 61,
  cleanAboveWords: 250,
  checkpointEvery: 5,
  serverUrl: 'http://127.0.0.1:8080/v1/chat/completions',
}

const DEFAULT_STATE: UnslopState = {
  settings: DEFAULT_SETTINGS,
  entries: {},
  lastKey: '',
  lastRaw: '',
  checkpoint: null,
}

const stateAtom = atom({ plugin: 'unslopper', key: 'state' } as const, DEFAULT_STATE)

const HELP_TEXT = [
  'Unslopper commands (Brief / Clean only):',
  '  /unslop auto      smart adaptive: skip <=60w, brief 61-250w, clean >250w',
  '  /unslop brief     switch to Brief mode and rewrite last reply',
  '  /unslop clean     switch to Clean mode and rewrite last reply',
  '  /unslop on | off  enable or disable automatic Unslopped cards',
  '  /unslop status    show mode, thresholds, and local llama-server health',
].join('\n')

// ---------- 2. State & settings helpers ----------

const runtime = {
  turnId: undefined as string | undefined,
  toolStepNotes: [] as string[],
  inFlight: new Set<string>(),
  baseSettings: { ...DEFAULT_SETTINGS } as UnslopSettings,
}

function normalizeModePref(raw: unknown): ModePref {
  const s = String(raw ?? 'auto').trim().toLowerCase()
  return s === 'brief' || s === 'clean' ? s : 'auto'
}

function wordCount(text: string): number {
  const t = text.trim()
  return t ? t.split(/\s+/).length : 0
}

/** Stable short FNV-1a key on normalized assistant text so AssistantMessage matches turn.complete. */
function textKey(text: string): string {
  const norm = text.trim().replace(/\s+/g, ' ')
  let h = 0x811c9dc5
  for (let i = 0; i < norm.length; i++) h = Math.imul(h ^ norm.charCodeAt(i), 0x01000193) >>> 0
  return `${norm.length}:${h.toString(16)}`
}

function pickMode(pref: ModePref, words: number, cleanAbove: number): UnslopMode {
  if (pref === 'brief' || pref === 'clean') return pref
  return words > cleanAbove ? 'clean' : 'brief'
}

function healthUrlFor(serverUrl: string): string {
  return serverUrl.replace(/\/v1\/chat\/completions\/?$/, '/health')
}

async function readState($: EngineInterface): Promise<UnslopState> {
  const cur = (await read($, stateAtom)) ?? DEFAULT_STATE
  return { ...DEFAULT_STATE, ...cur, settings: { ...runtime.baseSettings, ...(cur.settings ?? {}) } }
}

async function loadSavedSettings($: EngineInterface): Promise<UnslopSettings> {
  const saved = (await $.store.get(SETTINGS_KEY).catch(() => undefined)) as Partial<UnslopSettings> | undefined
  const merged: UnslopSettings = {
    ...runtime.baseSettings,
    ...(saved ?? {}),
    mode: normalizeModePref(saved?.mode ?? runtime.baseSettings.mode),
  }
  await update($, stateAtom, s => ({ ...(s ?? DEFAULT_STATE), settings: merged }))
  return merged
}

async function saveSettings($: EngineInterface, patch: Partial<UnslopSettings>): Promise<UnslopSettings> {
  const cur = (await readState($)).settings
  const next: UnslopSettings = {
    ...cur,
    ...patch,
    mode: normalizeModePref(patch.mode ?? cur.mode),
  }
  await $.store.set(SETTINGS_KEY, next).catch(() => undefined)
  await update($, stateAtom, s => ({ ...(s ?? DEFAULT_STATE), settings: next }))
  return next
}

function pruneEntries(entries: Record<string, UnslopEntry>): Record<string, UnslopEntry> {
  const keys = Object.keys(entries)
  if (keys.length <= MAX_ENTRIES) return entries
  const keep = keys.sort((a, b) => (entries[b]?.updatedAt ?? 0) - (entries[a]?.updatedAt ?? 0)).slice(0, MAX_ENTRIES)
  const out: Record<string, UnslopEntry> = {}
  for (const k of keep) out[k] = entries[k]!
  return out
}

// ---------- 3. Local llama-server client ----------

async function isServerHealthy($: EngineInterface, serverUrl: string): Promise<boolean> {
  try {
    const r = await $.http.fetch(healthUrlFor(serverUrl), { method: 'GET' })
    return r.ok
  } catch {
    return false
  }
}

async function callUnslopper(
  $: EngineInterface,
  text: string,
  mode: UnslopMode,
  serverUrl: string,
): Promise<string | undefined> {
  const clipped = text.length > MAX_INPUT_CHARS
    ? `${text.slice(0, MAX_INPUT_CHARS)}\n[...truncated for local context limit...]`
    : text.trim()
  const maxTokens = mode === 'brief' ? 200 : 700
  try {
    const r = await $.http.fetch(serverUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'unslopper-v9.2',
        temperature: 0.0,
        max_tokens: maxTokens,
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: `[mode=${mode} | format=auto]\n\n${clipped}` },
        ],
      }),
    })
    if (!r.ok) return undefined
    const data = JSON.parse(r.text) as { choices?: Array<{ message?: { content?: string } }> }
    let out = data.choices?.[0]?.message?.content ?? ''
    out = out.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
    out = out.replace(/^\s*<fmt:(?:prose|mixed|bullets|flowchart)>\s*\n?/i, '').trim()
    return out || undefined
  } catch {
    return undefined
  }
}

async function runUnslopForMessage(
  $: EngineInterface,
  rawText: string,
  mode: UnslopMode,
  force = false,
): Promise<void> {
  const key = textKey(rawText)
  const flightKey = `${key}:${mode}`
  if (runtime.inFlight.has(flightKey)) return
  const st = await readState($)
  const existing = st.entries[key]
  if (!force && existing?.[mode]) {
    await update($, stateAtom, s => {
      const prev = s.entries[key]
      if (!prev) return s
      return { ...s, entries: { ...s.entries, [key]: { ...prev, mode, loading: false, updatedAt: Date.now() } } }
    })
    return
  }

  runtime.inFlight.add(flightKey)
  try {
    if (!(await isServerHealthy($, st.settings.serverUrl))) return
    await update($, stateAtom, s => ({
      ...s,
      lastKey: key,
      lastRaw: rawText,
      entries: pruneEntries({
        ...s.entries,
        [key]: {
          ...(s.entries[key] ?? { mode, loading: true, updatedAt: Date.now() }),
          mode,
          loading: true,
          updatedAt: Date.now(),
        },
      }),
    }))

    const rewritten = await callUnslopper($, rawText, mode, st.settings.serverUrl)
    await update($, stateAtom, s => {
      const prev = s.entries[key]
      if (!rewritten) {
        if (prev && (prev.brief || prev.clean)) {
          return { ...s, entries: { ...s.entries, [key]: { ...prev, loading: false } } }
        }
        const nextEntries = { ...s.entries }
        delete nextEntries[key]
        return { ...s, entries: nextEntries }
      }
      return {
        ...s,
        entries: pruneEntries({
          ...s.entries,
          [key]: {
            ...(prev ?? { mode, loading: false, updatedAt: Date.now() }),
            mode,
            loading: false,
            [mode]: rewritten,
            updatedAt: Date.now(),
          },
        }),
      }
    })
  } finally {
    runtime.inFlight.delete(flightKey)
  }
}

async function runCheckpoint($: EngineInterface, stepCount: number, digest: string): Promise<void> {
  const st = await readState($)
  if (!st.settings.enabled) return
  if (!(await isServerHealthy($, st.settings.serverUrl))) return
  const rewritten = await callUnslopper($, digest, 'brief', st.settings.serverUrl)
  if (!rewritten) return
  await update($, stateAtom, s => ({ ...s, checkpoint: { steps: stepCount, text: rewritten } }))
}

// ---------- 4. Inline monochrome card renderer ----------

type InlineRun = { text: string; bold: boolean }

function parseInlineRuns(line: string): InlineRun[] {
  const runs: InlineRun[] = []
  const rx = /\*\*([^*]+)\*\*|`([^`]+)`/g
  let pos = 0
  let m: RegExpExecArray | null
  while ((m = rx.exec(line)) !== null) {
    if (m.index > pos) runs.push({ text: line.slice(pos, m.index), bold: false })
    runs.push({ text: m[1] ?? m[2] ?? '', bold: true })
    pos = rx.lastIndex
  }
  if (pos < line.length) runs.push({ text: line.slice(pos), bold: false })
  return runs.length ? runs : [{ text: line, bold: false }]
}

// ---------- 5. Hooks ----------

export const register: Register = (on, options) => {
  runtime.baseSettings = {
    enabled: true,
    mode: normalizeModePref(options['mode'] ?? 'auto'),
    minWords: Number(options['minWords'] ?? 61),
    cleanAboveWords: Number(options['cleanAboveWords'] ?? 250),
    checkpointEvery: Number(options['checkpointEvery'] ?? 5),
    serverUrl: String(options['serverUrl'] ?? DEFAULT_SETTINGS.serverUrl),
  }

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'unslop',
      description: 'Switch local Unslopper mode (auto | brief | clean | on | off | status)',
      argumentHint: 'auto | brief | clean | on | off | status',
    })
    const started = await next(e)
    await loadSavedSettings($)
    return started
  })

  on('command.run', { command: 'unslop' }, async ($, e) => {
    const arg = (e.args ?? '').trim().toLowerCase()
    if (!arg || arg === 'help' || arg === '?') return { text: HELP_TEXT }
    if (arg === 'off') {
      await saveSettings($, { enabled: false })
      return { text: 'Unslopper off. Run /unslop on to re-enable.' }
    }
    if (arg === 'on') {
      await saveSettings($, { enabled: true })
      return { text: 'Unslopper on.' }
    }
    if (arg === 'auto') {
      const s = await saveSettings($, { enabled: true, mode: 'auto' })
      return { text: `Unslopper mode: auto (skip <${s.minWords}w, brief <=${s.cleanAboveWords}w, clean >${s.cleanAboveWords}w).` }
    }
    if (arg === 'brief' || arg === 'clean') {
      await saveSettings($, { enabled: true, mode: arg })
      const st = await readState($)
      if (st.lastRaw) void runUnslopForMessage($, st.lastRaw, arg, false)
      return { text: `Unslopper mode set to ${arg}${st.lastRaw ? ' (updating last card)' : ''}.` }
    }
    if (arg === 'status') {
      const st = await readState($)
      const ok = await isServerHealthy($, st.settings.serverUrl)
      return {
        text: [
          `Unslopper: ${st.settings.enabled ? 'on' : 'off'} · mode=${st.settings.mode} (allowed: brief, clean)`,
          `Thresholds: minWords=${st.settings.minWords} · cleanAbove=${st.settings.cleanAboveWords} · checkpointEvery=${st.settings.checkpointEvery}`,
          `Server (${st.settings.serverUrl}): ${ok ? 'ready' : 'offline'}`,
        ].join('\n'),
      }
    }
    if (arg === 'full') {
      return { text: 'Full mode is disabled for Claude Code — use /unslop brief, /unslop clean, or /unslop auto.' }
    }
    return { text: `Unknown option "${arg}".\n${HELP_TEXT}` }
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      runtime.turnId = e.turnId
      runtime.toolStepNotes = []
      await update($, stateAtom, s => ({ ...(s ?? DEFAULT_STATE), checkpoint: null }))
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const result = yield* next(e)
    try {
      if (e.agentId === undefined && runtime.turnId === e.turnId && result.toolUses.length > 0) {
        const tools = result.toolUses.map(t => t.name).slice(0, 4).join(', ')
        const note = result.answer.trim().slice(0, 300)
        runtime.toolStepNotes.push(`Step ${runtime.toolStepNotes.length + 1}: tools=[${tools}]${note ? ` | ${note}` : ''}`)
        const st = await readState($)
        const every = st.settings.checkpointEvery
        if (st.settings.enabled && every > 0 && runtime.toolStepNotes.length % every === 0) {
          const digest = runtime.toolStepNotes.slice(-every).join('\n')
          void runCheckpoint($, runtime.toolStepNotes.length, digest)
        }
      }
    } catch {
      // Checkpoints are best-effort; never interrupt a turn step.
    }
    return result
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      runtime.turnId = undefined
      runtime.toolStepNotes = []
      await update($, stateAtom, s => ({ ...(s ?? DEFAULT_STATE), checkpoint: null }))
      const answer = (e.answer ?? '').trim()
      if (!e.isAborted && answer) {
        const st = await readState($)
        const wc = wordCount(answer)
        if (st.settings.enabled && wc >= st.settings.minWords) {
          const mode = pickMode(st.settings.mode, wc, st.settings.cleanAboveWords)
          void runUnslopForMessage($, answer, mode, false)
        }
      }
    }
    return next(e)
  })

  // Mid-turn 5-step progress summary band above composer (clears automatically when turn finishes)
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const st = await readState($)
    if (!st.checkpoint || e.props.hasSurvey) return next(e)
    const { Box, Text } = $.ui.resolve(e)
    return (
      <Box borderStyle="round" borderDimColor paddingX={1} flexDirection="column" gap={0}>
        <Box gap={1} alignItems="center">
          <Text color="blue" weight="bold">┃</Text>
          <Text weight="bold">▸ Progress ({st.checkpoint.steps} steps)</Text>
        </Box>
        <Text wrap="wrap">{st.checkpoint.text}</Text>
      </Box>
    )
  })

  // Render the monochrome Unslopped card (blue left bar only, Brief/Clean toggle) below Claude's final reply
  on('ui.render', { component: 'AssistantMessage' }, async ($, e, next) => {
    if (e.props.isSummary) return next(e)
    const st = await readState($)
    if (!st.settings.enabled) return next(e)
    const key = textKey(e.props.text)
    const entry = st.entries[key]
    if (!entry) return next(e)

    const body = entry[entry.mode]
    if (!body && !entry.loading) return next(e)

    const { Box, Text, Button } = $.ui.resolve(e)
    const lines = (body ?? '').split('\n').filter((l, i, arr) => l.trim() !== '' || (i > 0 && arr[i - 1]?.trim() !== ''))
    const rawMsg = e.props.text

    const switchMode = (target: UnslopMode) => {
      void runUnslopForMessage($, rawMsg, target, false)
    }

    return (
      <Box flexDirection="column" gap={1}>
        {await next(e)}
        <Box borderStyle="round" borderDimColor paddingX={1} flexDirection="column" gap={1}>
          <Box justifyContent="space-between" alignItems="center" gap={2}>
            <Box gap={1} alignItems="center" flexShrink={1}>
              <Text color="blue" weight="bold">┃</Text>
              <Text weight="bold">✦ Unslopped</Text>
              <Text dimColor size="footnote">{entry.loading ? `${entry.mode}…` : entry.mode}</Text>
            </Box>
            {e.surface === 'terminal' ? (
              <Text dimColor size="footnote">/unslop brief | clean</Text>
            ) : (
              <Box gap={1} alignItems="center" flexShrink={0}>
                <Button
                  key="brief"
                  variant={entry.mode === 'brief' ? 'primary' : 'secondary'}
                  label="Brief"
                  onPress={() => switchMode('brief')}
                />
                <Button
                  key="clean"
                  variant={entry.mode === 'clean' ? 'primary' : 'secondary'}
                  label="Clean"
                  onPress={() => switchMode('clean')}
                />
              </Box>
            )}
          </Box>
          {body ? (
            <Box flexDirection="column" gap={0}>
              {lines.map((ln, idx) => {
                if (!ln.trim()) return <Text key={`sp-${idx}`}> </Text>
                const runs = parseInlineRuns(ln)
                return (
                  <Box key={`ln-${idx}`} gap={1} alignItems="flex-start">
                    <Text color="blue">┃</Text>
                    <Text wrap="wrap">
                      {runs.map((r, ri) => (
                        r.bold
                          ? <Text key={`r-${idx}-${ri}`} weight="bold">{r.text}</Text>
                          : <Text key={`r-${idx}-${ri}`}>{r.text}</Text>
                      ))}
                    </Text>
                  </Box>
                )
              })}
            </Box>
          ) : (
            <Box gap={1}>
              <Text color="blue">┃</Text>
              <Text dimColor>Rewriting in {entry.mode}…</Text>
            </Box>
          )}
        </Box>
      </Box>
    )
  })
}
