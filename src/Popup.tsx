import { Bug, ExternalLink, LogOut, Rocket, ShieldCheck, UserCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import { STORAGE_KEYS, type RuntimeRequest, type RuntimeResponse, type TrelloMember } from './types'

function getDisplayName(member: TrelloMember) {
  return member.fullName?.trim() || member.username
}

function sendRuntimeMessage<T>(message: RuntimeRequest): Promise<RuntimeResponse<T>> {
  return chrome.runtime.sendMessage(message)
}

export default function Popup() {
  const [member, setMember] = useState<TrelloMember | null>(null)
  const [status, setStatus] = useState('')
  const [connecting, setConnecting] = useState(false)

  useEffect(() => {
    chrome.storage.local.get(STORAGE_KEYS.trelloMember).then((result) => {
      const storedMember = result[STORAGE_KEYS.trelloMember] as TrelloMember | undefined
      setMember(storedMember ?? null)
    })
  }, [])

  async function handleConnectTrello() {
    try {
      setConnecting(true)
      setStatus('Opening Trello authorization...')

      const response = await sendRuntimeMessage<TrelloMember>({ type: 'TRELLO_CONNECT' })
      if (!response.ok || !response.data) throw new Error(response.error || 'Could not connect Trello.')

      setMember(response.data)
      setStatus(`Connected as ${getDisplayName(response.data)}.`)
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Could not connect Trello.')
    } finally {
      setConnecting(false)
    }
  }

  async function handleDisconnect() {
    await sendRuntimeMessage({ type: 'TRELLO_DISCONNECT' })
    setMember(null)
    setStatus('Trello account disconnected.')
  }

  async function handleOpenReporter() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })

      if (!tab?.id) {
        setStatus('No active tab found.')
        return
      }

      await chrome.tabs.sendMessage(tab.id, { type: 'OPEN_REPORTER' })
      window.close()
    } catch {
      setStatus('Could not open reporter. Reload the current webpage, avoid chrome:// pages, then try again.')
    }
  }

  return (
    <main className="min-h-[560px] w-[390px] overflow-hidden bg-slate-950 text-white">
      <section className="relative p-6">
        <div className="absolute -right-16 -top-16 h-44 w-44 rounded-full bg-indigo-500/30 blur-3xl" />
        <div className="absolute -bottom-20 -left-16 h-48 w-48 rounded-full bg-fuchsia-500/20 blur-3xl" />

        <div className="relative">
          <div className="mb-5 flex items-center gap-3">
            <div className="rounded-2xl bg-slate-800 p-3 shadow-lg shadow-slate-950/30">
              <Bug size={28} />
            </div>
            <div>
              <p className="text-xs font-bold uppercase tracking-[0.24em] text-indigo-200">QC Toolkit</p>
              <h1 className="text-2xl font-black leading-tight">Bug Reporter</h1>
            </div>
          </div>

          <div className="mb-5 rounded-3xl border border-white/10 bg-white/[0.06] p-4 shadow-2xl backdrop-blur">
            <div className="mb-4 flex items-start gap-3">
              <ShieldCheck className="mt-0.5 text-emerald-300" size={22} />
              <p className="text-sm leading-6 text-slate-300">
                Connect your own Trello account once. Cards will be created by the connected account and will use boards that account can access.
              </p>
            </div>

            {member ? (
              <div className="rounded-3xl border border-emerald-300/20 bg-emerald-300/10 p-4">
                <div className="mb-4 flex items-center gap-3">
                  <div className="grid h-11 w-11 place-items-center rounded-2xl bg-emerald-300 text-slate-950 shadow-lg shadow-emerald-950/30">
                    <UserCheck size={22} />
                  </div>
                  <div>
                    <p className="text-xs font-bold uppercase tracking-[0.18em] text-emerald-100/80">Connected Trello</p>
                    <p className="text-lg font-black text-white">{getDisplayName(member)}</p>
                    <p className="text-xs text-emerald-100/70">@{member.username}</p>
                  </div>
                </div>
                <button className="flex w-full items-center justify-center gap-2 rounded-2xl border border-white/10 bg-white/10 px-4 py-3 font-bold transition hover:bg-white/15" onClick={handleDisconnect}>
                  <LogOut size={18} /> Disconnect
                </button>
              </div>
            ) : (
              <button className="flex w-full items-center justify-center gap-2 rounded-2xl bg-slate-800 px-4 py-3 font-black text-white shadow-lg shadow-slate-950/30 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-60" onClick={handleConnectTrello} disabled={connecting}>
                <UserCheck size={18} /> {connecting ? 'Connecting...' : 'Connect Trello'}
              </button>
            )}
          </div>

          {status && <div className="mb-4 rounded-2xl bg-indigo-500/15 p-3 text-sm text-indigo-100">{status}</div>}

          <button className="mb-3 flex w-full items-center justify-center gap-2 rounded-2xl bg-emerald-300 px-4 py-3 font-black text-slate-950 shadow-lg shadow-emerald-950/30 transition hover:bg-emerald-200" onClick={handleOpenReporter}>
            <Rocket size={18} /> Open Reporter on Current Tab
          </button>

          <a
            className="mt-4 flex items-center justify-center gap-2 rounded-2xl border border-indigo-300/20 bg-indigo-300/10 px-4 py-3 text-sm font-bold text-indigo-100 transition hover:bg-indigo-300/15"
            href="https://trello.com/app-key"
            target="_blank"
            rel="noreferrer"
          >
            Manage Trello API key <ExternalLink size={16} />
          </a>
        </div>
      </section>
    </main>
  )
}
