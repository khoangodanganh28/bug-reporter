import { clearTrelloAuth, createTrelloCard, getBoardLabels, getBoardMembers, getCurrentTrelloMember, getStoredTrelloConfig, getTrelloAuthUrl, saveCurrentTrelloMember, saveTrelloToken, trelloFetch, uploadScreenshot, uploadVideoAttachment, withAuth } from '../services/trello'
import { STORAGE_KEYS, type DiagnosticLog, type RecordedVideoPayload, type RuntimeRequest, type RuntimeResponse, type ScreenRecordingStatus, type TrelloBoard, type TrelloLabel, type TrelloList, type TrelloMember } from '../types'

const MAX_NETWORK_LOGS_PER_TAB = 100
const OFFSCREEN_DOCUMENT_PATH = 'offscreen.html'
const networkLogsByTab = new Map<number, DiagnosticLog[]>()
let creatingOffscreenDocument: Promise<void> | null = null
let activeRecordingStartedAt: number | null = null

function pushNetworkLog(tabId: number, entry: Omit<DiagnosticLog, 'id' | 'timestamp'>) {
  const logs = networkLogsByTab.get(tabId) ?? []
  logs.push({
    ...entry,
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
  })

  if (logs.length > MAX_NETWORK_LOGS_PER_TAB) logs.splice(0, logs.length - MAX_NETWORK_LOGS_PER_TAB)
  networkLogsByTab.set(tabId, logs)
}

async function captureVisibleTab(windowId?: number) {
  const targetWindowId = windowId ?? (await chrome.windows.getCurrent()).id
  if (!targetWindowId) throw new Error('Unable to determine the active Chrome window.')

  return chrome.tabs.captureVisibleTab(targetWindowId, { format: 'png' })
}

function extractTokenFromRedirectUrl(redirectUrl: string) {
  const hash = new URL(redirectUrl).hash
  const params = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash)
  return params.get('token')
}

async function connectTrello() {
  const redirectUrl = chrome.identity.getRedirectURL()
  const authUrl = getTrelloAuthUrl(redirectUrl)
  const responseUrl = await chrome.identity.launchWebAuthFlow({
    url: authUrl,
    interactive: true,
  })

  if (!responseUrl) throw new Error('Trello authorization was cancelled.')

  const token = extractTokenFromRedirectUrl(responseUrl)
  if (!token) throw new Error('Trello did not return an authorization token.')

  await saveTrelloToken(token)
  const member = await getCurrentTrelloMember(token)
  await saveCurrentTrelloMember(member)
  return member
}

async function ensureOffscreenDocument() {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH)
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [offscreenUrl],
  })

  if (existingContexts.length > 0) return

  if (!creatingOffscreenDocument) {
    creatingOffscreenDocument = chrome.offscreen.createDocument({
      url: OFFSCREEN_DOCUMENT_PATH,
      reasons: ['USER_MEDIA'],
      justification: 'Record the user-selected screen so it can be attached to a Trello bug report.',
    }).finally(() => {
      creatingOffscreenDocument = null
    })
  }

  await creatingOffscreenDocument
}

async function sendOffscreenMessage<T>(message: RuntimeRequest): Promise<T> {
  await ensureOffscreenDocument()
  const response = await chrome.runtime.sendMessage(message) as RuntimeResponse<T>
  if (!response.ok) throw new Error(response.error || 'Screen recording failed.')
  return response.data as T
}

async function handleRequest(request: RuntimeRequest): Promise<RuntimeResponse> {
  switch (request.type) {
    case 'CAPTURE_VISIBLE_TAB': {
      const screenshot = await captureVisibleTab()
      return { ok: true, data: screenshot }
    }

    case 'GET_NETWORK_LOGS': {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
      const tabLogs = tab?.id ? networkLogsByTab.get(tab.id) ?? [] : []
      return { ok: true, data: tabLogs }
    }

    case 'TRELLO_CONNECT': {
      const member = await connectTrello()
      return { ok: true, data: member }
    }

    case 'TRELLO_DISCONNECT': {
      await clearTrelloAuth()
      return { ok: true }
    }

    case 'TRELLO_GET_MEMBER': {
      const result = await chrome.storage.local.get(STORAGE_KEYS.trelloMember)
      const storedMember = result[STORAGE_KEYS.trelloMember] as TrelloMember | undefined
      return { ok: true, data: storedMember ?? null }
    }

    case 'TRELLO_GET_BOARDS': {
      const config = await getStoredTrelloConfig()
      const url = withAuth('/members/me/boards', config, {
        fields: 'name,closed',
        filter: 'open',
      })
      const boards = await trelloFetch<TrelloBoard[]>(url)
      return { ok: true, data: boards.filter((board) => !board.closed) }
    }

    case 'TRELLO_GET_LISTS': {
      const config = await getStoredTrelloConfig()
      const url = withAuth(`/boards/${request.boardId}/lists`, config, {
        fields: 'name,closed',
        filter: 'open',
      })
      const lists = await trelloFetch<TrelloList[]>(url)
      return { ok: true, data: lists.filter((list) => !list.closed) }
    }

    case 'TRELLO_GET_LABELS': {
      const labels = await getBoardLabels(request.boardId)
      return { ok: true, data: labels.filter((label) => label.name.trim() || label.color) satisfies TrelloLabel[] }
    }

    case 'TRELLO_GET_BOARD_MEMBERS': {
      const members = await getBoardMembers(request.boardId)
      return { ok: true, data: members }
    }

    case 'TRELLO_CREATE_CARD': {
      const card = await createTrelloCard(
        request.payload.listId,
        request.payload.title,
        request.payload.description,
        request.payload.idLabels ?? [],
        request.payload.idMembers ?? [],
      )
      return { ok: true, data: card }
    }

    case 'TRELLO_ATTACH_SCREENSHOT': {
      const attachment = await uploadScreenshot(
        request.payload.cardId,
        request.payload.base64Image,
        request.payload.filename,
      )
      return { ok: true, data: attachment }
    }

    case 'START_SCREEN_RECORDING': {
      const recording = await sendOffscreenMessage<{ startedAt: number }>({ type: 'OFFSCREEN_START_RECORDING', target: 'offscreen' })
      activeRecordingStartedAt = recording.startedAt
      return { ok: true, data: recording }
    }

    case 'STOP_SCREEN_RECORDING': {
      const video = await sendOffscreenMessage<RecordedVideoPayload>({ type: 'OFFSCREEN_STOP_RECORDING', target: 'offscreen' })
      activeRecordingStartedAt = null
      return { ok: true, data: video }
    }

    case 'GET_SCREEN_RECORDING_STATUS': {
      return { ok: true, data: { recording: activeRecordingStartedAt !== null, startedAt: activeRecordingStartedAt ?? undefined } satisfies ScreenRecordingStatus }
    }

    case 'TRELLO_ATTACH_VIDEO': {
      const attachment = await uploadVideoAttachment(request.payload.cardId, request.payload.video)
      return { ok: true, data: attachment }
    }

    default:
      return { ok: false, error: 'Unsupported background request.' }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  console.info('[One-Click Bug Reporter] Extension installed.')
})

chrome.webRequest.onCompleted.addListener(
  (details) => {
    if (details.tabId < 0 || details.statusCode < 400) return
    pushNetworkLog(details.tabId, {
      level: 'network',
      source: 'webRequest',
      message: `${details.method} ${details.statusCode} - ${details.url}`,
    })
  },
  { urls: ['<all_urls>'] },
)

chrome.webRequest.onErrorOccurred.addListener(
  (details) => {
    if (details.tabId < 0) return
    pushNetworkLog(details.tabId, {
      level: 'network',
      source: 'webRequest',
      message: `${details.method} FAILED ${details.error} - ${details.url}`,
    })
  },
  { urls: ['<all_urls>'] },
)

chrome.tabs.onRemoved.addListener((tabId) => {
  networkLogsByTab.delete(tabId)
})

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return

  try {
    const screenshot = await captureVisibleTab(tab.windowId)
    await chrome.tabs.sendMessage(tab.id, { type: 'OPEN_REPORTER', screenshot } satisfies RuntimeRequest)
  } catch (error) {
    console.warn('Unable to open reporter on this tab:', error)
  }
})

chrome.runtime.onMessage.addListener((request: RuntimeRequest, _sender, sendResponse) => {
  handleRequest(request)
    .then(sendResponse)
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'Unexpected extension error.'
      sendResponse({ ok: false, error: message } satisfies RuntimeResponse)
    })

  return true
})
