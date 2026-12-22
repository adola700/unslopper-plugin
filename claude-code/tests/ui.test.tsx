import { expect, test } from 'claude-code/testing'

const SAMPLE_REPLY =
  'Here is a long verbose explanation with lots of fluff and architectural buzzwords about how we parallelized thirty-two workers across six hundred seventy eight blocks to achieve massive speedups across your local machine without causing swap thrashing or memory pressure on sixteen gigabytes of unified RAM today.'

function textKey(text: string): string {
  const norm = text.trim().replace(/\s+/g, ' ')
  let h = 0x811c9dc5
  for (let i = 0; i < norm.length; i++) h = Math.imul(h ^ norm.charCodeAt(i), 0x01000193) >>> 0
  return `${norm.length}:${h.toString(16)}`
}

const BASE_SETTINGS = {
  enabled: true,
  mode: 'auto',
  minWords: 61,
  cleanAboveWords: 250,
  checkpointEvery: 5,
  serverUrl: 'http://127.0.0.1:8080/v1/chat/completions',
}

test('renders monochrome Unslopped card with Brief and Clean buttons on desktop', async ($, on) => {
  const key = textKey(SAMPLE_REPLY)
  const state = {
    settings: BASE_SETTINGS,
    lastKey: key,
    lastRaw: SAMPLE_REPLY,
    checkpoint: null,
    entries: {
      [key]: {
        mode: 'brief',
        loading: false,
        brief: 'Parallel block fetches cut download time nearly in half with **zero swap**.',
        updatedAt: 1,
      },
    },
  }
  on('state.get', () => ({ value: { value: state, version: 1 } }))

  const ui = await $.ui.mount({
    plugin: 'unslopper',
    surface: 'desktop',
    component: 'AssistantMessage',
    props: { text: SAMPLE_REPLY, isSummary: false },
  } as never)

  expect((await ui.find({ type: 'Text', text: /✦ Unslopped/ })) !== undefined).toBe(true)
  expect((await ui.find({ type: 'Button', key: 'brief' })) !== undefined).toBe(true)
  expect((await ui.find({ type: 'Button', key: 'clean' })) !== undefined).toBe(true)
  expect(await ui.find({ type: 'Button', key: 'full' })).toBeUndefined()
  await ui.unmount()
})

test('renders card cleanly in terminal with /unslop hint and no buttons', async ($, on) => {
  const key = textKey(SAMPLE_REPLY)
  const state = {
    settings: BASE_SETTINGS,
    lastKey: key,
    lastRaw: SAMPLE_REPLY,
    checkpoint: null,
    entries: {
      [key]: {
        mode: 'clean',
        loading: false,
        clean: '32 parallel workers doubled download speed from 3.0 to 5.5 MiB/s.',
        updatedAt: 1,
      },
    },
  }
  on('state.get', () => ({ value: { value: state, version: 1 } }))

  const ui = await $.ui.mount({
    plugin: 'unslopper',
    surface: 'terminal',
    component: 'AssistantMessage',
    props: { text: SAMPLE_REPLY, isSummary: false },
  } as never)

  expect((await ui.find({ type: 'Text', text: /✦ Unslopped/ })) !== undefined).toBe(true)
  expect((await ui.find({ type: 'Text', text: /\/unslop brief \| clean/ })) !== undefined).toBe(true)
  expect(await ui.find({ type: 'Button', key: 'brief' })).toBeUndefined()
  await ui.unmount()
})

test('renders nothing extra when reply was skipped (not in entries)', async ($, on) => {
  const state = { settings: BASE_SETTINGS, lastKey: '', lastRaw: '', checkpoint: null, entries: {} }
  on('state.get', () => ({ value: { value: state, version: 1 } }))

  const ui = await $.ui.mount({
    plugin: 'unslopper',
    surface: 'desktop',
    component: 'AssistantMessage',
    props: { text: 'Short ok.', isSummary: false },
  } as never)

  expect(await ui.find({ type: 'Text', text: /✦ Unslopped/ })).toBeUndefined()
  await ui.unmount()
})

test('pressing Clean button fetches clean mode from local server', async ($, on) => {
  const key = textKey(SAMPLE_REPLY)
  const initial = {
    settings: BASE_SETTINGS,
    lastKey: key,
    lastRaw: SAMPLE_REPLY,
    checkpoint: null,
    entries: {
      [key]: { mode: 'brief', loading: false, brief: 'Short brief version.', updatedAt: 1 },
    },
  }
  let gotBody = ''
  let resolveFetch: (() => void) | undefined
  const fetched = new Promise<void>(r => { resolveFetch = r })

  on('state.get', (_, e, next) => {
    const res = next(e)
    return Promise.resolve(res).then(v => (v && typeof v === 'object' && 'value' in v && (v as { value?: { value?: unknown } }).value?.value !== undefined ? v : { value: { value: initial, version: 0 } })) as never
  })
  on('http.fetch', (_, e) => {
    const req = e as { url: string; init?: { method?: string; body?: string } }
    if (req.url.endsWith('/health')) {
      return { value: { ok: true, status: 200, statusText: 'OK', headers: {}, text: '{"status":"ok"}' } as never }
    }
    gotBody = String(req.init?.body ?? '')
    resolveFetch?.()
    return {
      value: {
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: {},
        text: JSON.stringify({ choices: [{ message: { content: '<fmt:prose>\nCrisp clean rewrite.' } }] }),
      } as never,
    }
  })

  const ui = await $.ui.mount({
    plugin: 'unslopper',
    surface: 'desktop',
    component: 'AssistantMessage',
    props: { text: SAMPLE_REPLY, isSummary: false },
  } as never)

  await ui.press({ key: 'clean' })
  await fetched
  expect(gotBody.includes('[mode=clean | format=auto]')).toBe(true)
  await ui.unmount()
})

test('renders 5-step progress checkpoint band in AbovePrompt when active', async ($, on) => {
  const state = {
    settings: BASE_SETTINGS,
    lastKey: '',
    lastRaw: '',
    checkpoint: { steps: 5, text: 'Validated schemas and benchmarked server latency.' },
    entries: {},
  }
  on('state.get', () => ({ value: { value: state, version: 1 } }))

  const ui = await $.ui.mount({
    plugin: 'unslopper',
    surface: 'terminal',
    component: 'AbovePrompt',
    props: { hasSurvey: false },
  } as never)

  expect((await ui.find({ type: 'Text', text: /▸ Progress \(5 steps\)/ })) !== undefined).toBe(true)
  expect((await ui.find({ type: 'Text', text: /Validated schemas/ })) !== undefined).toBe(true)
  await ui.unmount()
})
