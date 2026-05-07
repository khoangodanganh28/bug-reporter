import type { RecordedVideoPayload, RuntimeRequest, RuntimeResponse } from './types'

let mediaRecorder: MediaRecorder | null = null
let recordingStream: MediaStream | null = null
let chunks: BlobPart[] = []
let startedAt = 0
let mimeType = 'video/webm'

function pickMimeType() {
  const candidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ]

  return candidates.find((candidate) => MediaRecorder.isTypeSupported(candidate)) ?? 'video/webm'
}

function blobToDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('Could not read the recorded video.'))
    reader.readAsDataURL(blob)
  })
}

function cleanupRecording() {
  recordingStream?.getTracks().forEach((track) => track.stop())
  recordingStream = null
  mediaRecorder = null
  chunks = []
  startedAt = 0
}

async function startRecording() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') {
    throw new Error('Screen recording is already running.')
  }

  chunks = []
  mimeType = pickMimeType()

  recordingStream = await navigator.mediaDevices.getDisplayMedia({
    video: {
      width: { ideal: 1280, max: 1280 },
      height: { ideal: 720, max: 720 },
      frameRate: { ideal: 24, max: 30 },
    },
    audio: false,
  })

  mediaRecorder = new MediaRecorder(recordingStream, {
    mimeType,
    videoBitsPerSecond: 2_000_000,
  })

  mediaRecorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data)
  }

  mediaRecorder.onstop = () => {
    recordingStream?.getTracks().forEach((track) => track.stop())
  }

  recordingStream.getVideoTracks()[0]?.addEventListener('ended', () => {
    if (mediaRecorder?.state === 'recording') mediaRecorder.stop()
  })

  mediaRecorder.start(1000)
  startedAt = Date.now()

  return { startedAt }
}

async function stopRecording(): Promise<RecordedVideoPayload> {
  if (!mediaRecorder || mediaRecorder.state === 'inactive') {
    throw new Error('No active screen recording to stop.')
  }

  const recorder = mediaRecorder

  await new Promise<void>((resolve) => {
    recorder.addEventListener('stop', () => resolve(), { once: true })
    recorder.stop()
  })

  const blob = new Blob(chunks, { type: mimeType })
  const dataUrl = await blobToDataUrl(blob)
  const durationMs = Math.max(0, Date.now() - startedAt)
  const payload: RecordedVideoPayload = {
    dataUrl,
    filename: `bug-recording-${Date.now()}.webm`,
    mimeType: blob.type || 'video/webm',
    size: blob.size,
    durationMs,
  }

  cleanupRecording()
  return payload
}

chrome.runtime.onMessage.addListener((request: RuntimeRequest, _sender, sendResponse: (response: RuntimeResponse) => void) => {
  if (!('target' in request) || request.target !== 'offscreen') return false

  async function respond() {
    try {
      if (request.type === 'OFFSCREEN_START_RECORDING') {
        const result = await startRecording()
        sendResponse({ ok: true, data: result })
        return
      }

      if (request.type === 'OFFSCREEN_STOP_RECORDING') {
        const result = await stopRecording()
        sendResponse({ ok: true, data: result })
        return
      }

      sendResponse({ ok: false, error: 'Unsupported offscreen request.' })
    } catch (error) {
      cleanupRecording()
      sendResponse({ ok: false, error: error instanceof Error ? error.message : 'Screen recording failed.' })
    }
  }

  respond()
  return true
})
