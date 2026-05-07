import { TRELLO_APP_CONFIG, hasTrelloApiKey } from '../config/trelloConfig'
import { STORAGE_KEYS, type RecordedVideoPayload, type TrelloCard, type TrelloConfig, type TrelloLabel, type TrelloMember } from '../types'

const TRELLO_BASE_URL = 'https://api.trello.com/1'

export function getTrelloAuthUrl(returnUrl: string) {
  if (!hasTrelloApiKey()) throw new Error('Missing Trello API Key in src/config/trelloConfig.ts.')

  const url = new URL('https://trello.com/1/authorize')
  url.searchParams.set('expiration', 'never')
  url.searchParams.set('name', 'One-Click Bug Reporter')
  url.searchParams.set('scope', 'read,write')
  url.searchParams.set('response_type', 'token')
  url.searchParams.set('callback_method', 'fragment')
  url.searchParams.set('return_url', returnUrl)
  url.searchParams.set('key', TRELLO_APP_CONFIG.apiKey)

  return url.toString()
}

export async function getStoredTrelloToken() {
  const result = await chrome.storage.local.get(STORAGE_KEYS.trelloToken)
  const token = result[STORAGE_KEYS.trelloToken]

  if (typeof token === 'string' && token.trim()) return token.trim()

  throw new Error('Please connect Trello from the extension popup before opening the reporter.')
}

export async function saveTrelloToken(token: string) {
  await chrome.storage.local.set({ [STORAGE_KEYS.trelloToken]: token.trim() })
}

export async function clearTrelloAuth() {
  await chrome.storage.local.remove([STORAGE_KEYS.trelloToken, STORAGE_KEYS.trelloMember, STORAGE_KEYS.trelloConfig])
}

export async function getStoredTrelloConfig(): Promise<TrelloConfig> {
  if (!hasTrelloApiKey()) throw new Error('Missing Trello API Key in src/config/trelloConfig.ts.')

  return {
    apiKey: TRELLO_APP_CONFIG.apiKey,
    token: await getStoredTrelloToken(),
  }
}

export function withAuth(path: string, config: TrelloConfig, params?: Record<string, string>) {
  const url = new URL(`${TRELLO_BASE_URL}${path}`)
  url.searchParams.set('key', config.apiKey)
  if (config.token) url.searchParams.set('token', config.token)

  Object.entries(params ?? {}).forEach(([key, value]) => {
    if (value !== undefined && value !== '') url.searchParams.set(key, value)
  })

  return url.toString()
}

export async function trelloFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)

  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(text || `Trello request failed with status ${response.status}`)
  }

  return response.json() as Promise<T>
}

export async function getCurrentTrelloMember(token?: string) {
  const config: TrelloConfig = {
    apiKey: TRELLO_APP_CONFIG.apiKey,
    token: token ?? await getStoredTrelloToken(),
  }
  const url = withAuth('/members/me', config, { fields: 'username,fullName,avatarUrl' })
  return trelloFetch<TrelloMember>(url)
}

export async function saveCurrentTrelloMember(member: TrelloMember) {
  await chrome.storage.local.set({ [STORAGE_KEYS.trelloMember]: member })
}

export function base64ToBlob(dataUrl: string) {
  const [metadata, base64] = dataUrl.split(',')
  const mime = metadata.match(/data:(.*?);base64/)?.[1] ?? 'image/png'
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)

  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index)
  }

  return new Blob([bytes], { type: mime })
}

export async function getBoardLabels(boardId: string) {
  const config = await getStoredTrelloConfig()
  const url = withAuth(`/boards/${boardId}/labels`, config, { fields: 'name,color' })
  return trelloFetch<TrelloLabel[]>(url)
}

export async function getBoardMembers(boardId: string) {
  const config = await getStoredTrelloConfig()
  const url = withAuth(`/boards/${boardId}/members`, config, { fields: 'username,fullName,avatarUrl' })
  return trelloFetch<TrelloMember[]>(url)
}

export async function createTrelloCard(listId: string, title: string, description: string, idLabels: string[] = [], idMembers: string[] = []) {
  const config = await getStoredTrelloConfig()
  const url = withAuth('/cards', config)
  const body = new URLSearchParams({ idList: listId, name: title, desc: description })
  if (idLabels.length > 0) body.set('idLabels', idLabels.join(','))
  if (idMembers.length > 0) body.set('idMembers', idMembers.join(','))

  return trelloFetch<TrelloCard>(url, {
    method: 'POST',
    body,
  })
}

export async function uploadScreenshot(cardId: string, base64Image: string, filename = 'bug-screenshot.png') {
  const config = await getStoredTrelloConfig()
  const url = withAuth(`/cards/${cardId}/attachments`, config)
  const blob = base64ToBlob(base64Image)
  const formData = new FormData()
  formData.append('file', blob, filename)
  formData.append('name', filename)

  return trelloFetch(url, {
    method: 'POST',
    body: formData,
  })
}

export async function uploadVideoAttachment(cardId: string, video: RecordedVideoPayload) {
  const config = await getStoredTrelloConfig()
  const url = `${TRELLO_BASE_URL}/cards/${cardId}/attachments`
  const blob = base64ToBlob(video.dataUrl)
  const formData = new FormData()
  formData.append('file', blob, video.filename)
  formData.append('name', video.filename)
  formData.append('key', config.apiKey)
  formData.append('token', config.token ?? '')

  try {
    return await trelloFetch(url, {
      method: 'POST',
      body: formData,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Video upload failed.'
    const lowerMessage = message.toLowerCase()
    if (lowerMessage.includes('too large') || lowerMessage.includes('exceed') || lowerMessage.includes('413') || lowerMessage.includes('request entity')) {
      throw new Error('The recording is too large for Trello attachments. Please record a shorter video and try again.', { cause: error })
    }
    throw new Error(`Video upload failed: ${message}`, { cause: error })
  }
}
