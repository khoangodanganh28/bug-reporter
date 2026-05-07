import { createRoot } from 'react-dom/client'
import BugReporterApp from './BugReporterApp.tsx'
import './content.css'
import type { DiagnosticLog, DiagnosticsSnapshot, RuntimeRequest } from '../types.ts'

const MAX_LOGS = 50
const logs: DiagnosticLog[] = []
let root: ReturnType<typeof createRoot> | null = null
let container: HTMLDivElement | null = null
let isOpen = false

function serializeArgs(args: unknown[]) {
  return args
    .map((arg) => {
      if (typeof arg === 'string') return arg
      if (arg instanceof Error) return `${arg.name}: ${arg.message}\n${arg.stack ?? ''}`
      try {
        return JSON.stringify(arg)
      } catch {
        return String(arg)
      }
    })
    .join(' ')
}

function pushLog(entry: Omit<DiagnosticLog, 'id' | 'timestamp'>) {
  logs.push({
    ...entry,
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
  })

  if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS)
}

const originalLog = console.log.bind(console)
const originalError = console.error.bind(console)

console.log = (...args: unknown[]) => {
  pushLog({ level: 'log', message: serializeArgs(args), source: 'console.log' })
  originalLog(...args)
}

console.error = (...args: unknown[]) => {
  pushLog({ level: 'error', message: serializeArgs(args), source: 'console.error' })
  originalError(...args)
}

const originalFetch = window.fetch.bind(window)
window.fetch = async (...args: Parameters<typeof fetch>) => {
  const response = await originalFetch(...args)
  if (response.status >= 400) {
    const url = typeof args[0] === 'string' ? args[0] : args[0] instanceof URL ? args[0].toString() : args[0].url
    pushLog({
      level: 'network',
      source: 'fetch',
      message: `${response.status} ${response.statusText} - ${url}`,
    })
  }
  return response
}

const OriginalXHR = window.XMLHttpRequest
const originalOpen = OriginalXHR.prototype.open
const originalSend = OriginalXHR.prototype.send

OriginalXHR.prototype.open = function patchedOpen(method: string, url: string | URL, isAsync = true, username?: string | null, password?: string | null) {
  this.addEventListener('loadend', () => {
    if (this.status >= 400) {
      pushLog({
        level: 'network',
        source: 'XMLHttpRequest',
        message: `${method} ${this.status} ${this.statusText} - ${String(url)}`,
      })
    }
  })
  return originalOpen.call(this, method, url, Boolean(isAsync), username ?? undefined, password ?? undefined)
}

OriginalXHR.prototype.send = function patchedSend(body?: Document | XMLHttpRequestBodyInit | null) {
  return originalSend.call(this, body)
}

function shouldExcludeStorageKey(key: string) {
  const normalizedKey = key.toLowerCase()
  return normalizedKey.startsWith('miobugreporter.') || normalizedKey.startsWith('bugreporter.') || normalizedKey.includes('one-click-bug-reporter')
}

function readStorage(storage: Storage) {
  const snapshot: Record<string, string> = {}

  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index)
    if (!key || shouldExcludeStorageKey(key)) continue
    snapshot[key] = storage.getItem(key) ?? ''
  }

  return snapshot
}

function getDiagnostics(): DiagnosticsSnapshot {
  return {
    logs: [...logs],
    environment: {
      url: window.location.href,
      userAgent: navigator.userAgent,
      language: navigator.language,
      platform: navigator.platform,
      screen: `${window.screen.width}x${window.screen.height}`,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      timestamp: new Date().toISOString(),
    },
    storage: {
      localStorage: readStorage(window.localStorage),
      sessionStorage: readStorage(window.sessionStorage),
    },
  }
}

async function openReporter(screenshot?: string) {
  if (isOpen) return
  isOpen = true

  container = document.createElement('div')
  container.id = 'one-click-bug-reporter-root'
  document.documentElement.appendChild(container)

  const diagnostics = getDiagnostics()
  try {
    const response = await chrome.runtime.sendMessage({ type: 'GET_NETWORK_LOGS' } satisfies RuntimeRequest)
    if (response?.ok && Array.isArray(response.data)) {
      diagnostics.logs = [...diagnostics.logs, ...response.data]
    }
  } catch {
    // Keep reporter usable even if background network logs are unavailable.
  }

  root = createRoot(container)
  root.render(<BugReporterApp diagnostics={diagnostics} initialScreenshot={screenshot} onClose={closeReporter} />)
}

function closeReporter() {
  isOpen = false
  root?.unmount()
  root = null
  container?.remove()
  container = null
}

chrome.runtime.onMessage.addListener((request: RuntimeRequest, _sender, sendResponse) => {
  if (request.type === 'OPEN_REPORTER') {
    openReporter(request.screenshot)
    sendResponse({ ok: true })
    return false
  }

  if (request.type === 'GET_DIAGNOSTICS') {
    sendResponse({ ok: true, data: getDiagnostics() })
    return false
  }

  return false
})
