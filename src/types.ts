export type TrelloConfig = {
  apiKey: string
  token?: string
  lastBoardId?: string
  lastListId?: string
}

export type TrelloBoard = {
  id: string
  name: string
  closed?: boolean
}

export type TrelloList = {
  id: string
  name: string
  closed?: boolean
}

export type TrelloLabel = {
  id: string
  idBoard: string
  name: string
  color: string | null
}

export type TrelloCard = {
  id: string
  name: string
  shortUrl?: string
  url?: string
}

export type TrelloMember = {
  id: string
  username: string
  fullName?: string
  avatarUrl?: string
}

export type LogLevel = 'log' | 'error' | 'network'

export type DiagnosticLog = {
  id: string
  level: LogLevel
  timestamp: string
  message: string
  source?: string
}

export type EnvironmentInfo = {
  url: string
  userAgent: string
  language: string
  platform: string
  screen: string
  viewport: string
  timestamp: string
}

export type ClientStorageSnapshot = {
  localStorage: Record<string, string>
  sessionStorage: Record<string, string>
}

export type DiagnosticsSnapshot = {
  logs: DiagnosticLog[]
  environment: EnvironmentInfo
  storage: ClientStorageSnapshot
}

export type TrelloCreateCardPayload = {
  listId: string
  title: string
  description: string
  idLabels?: string[]
  idMembers?: string[]
}

export type TrelloAttachmentPayload = {
  cardId: string
  base64Image: string
  filename?: string
}

export type RecordedVideoPayload = {
  dataUrl: string
  filename: string
  mimeType: string
  size: number
  durationMs: number
}

export type TrelloVideoAttachmentPayload = {
  cardId: string
  video: RecordedVideoPayload
}

export type ScreenRecordingStatus = {
  recording: boolean
  startedAt?: number
}

export type RuntimeRequest =
  | { type: 'OPEN_REPORTER'; screenshot?: string }
  | { type: 'GET_DIAGNOSTICS' }
  | { type: 'CAPTURE_VISIBLE_TAB' }
  | { type: 'TRELLO_CONNECT' }
  | { type: 'TRELLO_DISCONNECT' }
  | { type: 'TRELLO_GET_MEMBER' }
  | { type: 'TRELLO_GET_BOARDS' }
  | { type: 'GET_NETWORK_LOGS' }
  | { type: 'TRELLO_GET_LISTS'; boardId: string }
  | { type: 'TRELLO_GET_LABELS'; boardId: string }
  | { type: 'TRELLO_GET_BOARD_MEMBERS'; boardId: string }
  | { type: 'TRELLO_CREATE_CARD'; payload: TrelloCreateCardPayload }
  | { type: 'TRELLO_ATTACH_SCREENSHOT'; payload: TrelloAttachmentPayload }
  | { type: 'START_SCREEN_RECORDING' }
  | { type: 'STOP_SCREEN_RECORDING' }
  | { type: 'GET_SCREEN_RECORDING_STATUS' }
  | { type: 'OFFSCREEN_START_RECORDING'; target: 'offscreen' }
  | { type: 'OFFSCREEN_STOP_RECORDING'; target: 'offscreen' }
  | { type: 'TRELLO_ATTACH_VIDEO'; payload: TrelloVideoAttachmentPayload }

export type RuntimeResponse<T = unknown> = {
  ok: boolean
  data?: T
  error?: string
}

export const STORAGE_KEYS = {
  trelloConfig: 'bugReporter.trelloConfig',
  trelloToken: 'bugReporter.trelloToken',
  trelloMember: 'bugReporter.trelloMember',
} as const
