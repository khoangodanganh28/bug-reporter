import type { TrelloConfig } from '../types'

/**
 * Shared Trello application key.
 *
 * The key identifies this extension/app. Each user must authorize Trello from
 * the popup so the extension can store and use that user's own token.
 */
export const TRELLO_APP_CONFIG: TrelloConfig = {
  apiKey: 'e9f2a36f18610979a5c323bd9483a17c',
}

export function hasTrelloApiKey() {
  return Boolean(TRELLO_APP_CONFIG.apiKey)
}
