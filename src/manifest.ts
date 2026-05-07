import type { ManifestV3Export } from '@crxjs/vite-plugin'

const manifest: ManifestV3Export = {
  manifest_version: 3,
  name: 'One-Click Bug Reporter',
  description: 'Capture screenshots, collect console/network diagnostics, and create Trello bug cards in one click.',
  version: '1.0.0',
  action: {
    default_title: 'Open Bug Reporter',
  },
  background: {
    service_worker: 'src/background/index.ts',
    type: 'module',
  },
  content_scripts: [
    {
      matches: ['<all_urls>'],
      js: ['src/content/index.tsx'],
      run_at: 'document_start',
    },
  ],
  permissions: ['activeTab', 'storage', 'tabs', 'scripting', 'webRequest', 'identity', 'offscreen'],
  host_permissions: ['<all_urls>', 'https://api.trello.com/*', 'https://trello.com/*'],
  icons: {
    16: 'icons/icon16.png',
    32: 'icons/icon32.png',
    48: 'icons/icon48.png',
    128: 'icons/icon128.png',
  },
}

export default manifest
