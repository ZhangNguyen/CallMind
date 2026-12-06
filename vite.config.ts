import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Plugin } from 'vite'
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { cloudflare } from "@cloudflare/vite-plugin";

// Dev only: voice on the owner's ChatGPT (Codex) quota instead of OPENAI_API_KEY.
// The Agents SDK posts its SDP offer here (`session.connect({ apiKey: 'ek_codex', url: `${location.origin}/api/voice/codex-call` })`;
// the key is ignored, the `ek_` prefix only satisfies the SDK's browser check);
// we wrap it the way Codex does and forward it to ChatGPT's realtime backend. Tools/instructions follow via session.update.
// shortcut: uses Codex's own token from ~/.codex/auth.json with no refresh; open Codex to refresh it on 401.
const CODEX_CALLS_URL = 'https://chatgpt.com/backend-api/codex/realtime/calls'
const CODEX_VOICE_MODEL = 'gpt-realtime-2.1'
const CODEX_RESPONSES_URL = 'https://chatgpt.com/backend-api/codex/responses'
const CODEX_BRAIN_MODEL = 'gpt-6-luna'

function codexVoice(): Plugin {
  return {
    name: 'codex-voice',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/api/voice/codex-call', async (req, res) => {
        const send = (status: number, body: string, type = 'application/json') => {
          res.statusCode = status
          res.setHeader('content-type', type)
          res.end(body)
        }
        // The token spends the owner's quota: never serve it to other machines (e.g. `vite --host`).
        if (!/^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress ?? '')) return send(403, '{"error":"local only"}')
        if (req.method !== 'POST') return send(405, '{"error":"POST only"}')
        let sdp = ''
        for await (const chunk of req) {
          sdp += chunk
          if (sdp.length > 20000) return send(400, '{"error":"SDP too large"}')
        }
        if (!sdp.startsWith('v=0')) return send(400, '{"error":"Invalid SDP offer"}')
        try {
          const file = path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'auth.json')
          const { tokens } = JSON.parse(await readFile(file, 'utf8'))
          if (!tokens?.access_token || !tokens?.account_id) return send(401, '{"error":"ChatGPT login not found. Sign in to Codex first."}')
          const r = await fetch(CODEX_CALLS_URL, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${tokens.access_token}`,
              'chatgpt-account-id': tokens.account_id,
              'content-type': 'application/json',
              originator: 'codex_cli_rs',
            },
            body: JSON.stringify({ sdp, session: { type: 'realtime', model: CODEX_VOICE_MODEL } }),
          })
          const body = await r.text()
          if (!r.ok) server.config.logger.error(`[codex-voice] ${r.status} ${body.slice(0, 300)}`)
          send(r.status, body, r.ok ? 'application/sdp' : 'application/json')
        } catch (e) {
          send(500, JSON.stringify({ error: (e as Error).message }))
        }
      })
      // The voice session's text brain (spec §7.12): same token and local-only rule, Responses API streamed straight back.
      server.middlewares.use('/api/brain/codex', async (req, res) => {
        const send = (status: number, body: string) => {
          res.statusCode = status
          res.setHeader('content-type', 'application/json')
          res.end(body)
        }
        if (!/^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress ?? '')) return send(403, '{"error":"local only"}')
        if (req.method !== 'POST') return send(405, '{"error":"POST only"}')
        let raw = ''
        for await (const chunk of req) {
          raw += chunk
          if (raw.length > 2_000_000) return send(413, '{"error":"too large"}')
        }
        try {
          const body = JSON.parse(raw)
          const file = path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'auth.json')
          const { tokens } = JSON.parse(await readFile(file, 'utf8'))
          if (!tokens?.access_token || !tokens?.account_id) return send(401, '{"error":"ChatGPT login not found. Sign in to Codex first."}')
          const ac = new AbortController()
          res.on('close', () => ac.abort())
          const r = await fetch(CODEX_RESPONSES_URL, {
            method: 'POST',
            signal: ac.signal,
            headers: {
              authorization: `Bearer ${tokens.access_token}`,
              'chatgpt-account-id': tokens.account_id,
              'content-type': 'application/json',
              originator: 'codex_cli_rs',
            },
            body: JSON.stringify({ ...body, model: CODEX_BRAIN_MODEL, stream: true, store: false }),
          })
          if (!r.ok || !r.body) {
            server.config.logger.error(`[codex-brain] ${r.status} ${(await r.text()).slice(0, 300)}`)
            return send(502, '{"error":"UPSTREAM"}')
          }
          res.statusCode = 200
          res.setHeader('content-type', 'text/event-stream')
          for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) res.write(chunk)
          res.end()
        } catch (e) {
          if (!res.headersSent) send(500, JSON.stringify({ error: (e as Error).message }))
          else res.end()
        }
      })
    },
  }
}

// Dev: the same CSP that public/_headers gives the code-mode worker in production.
function sandboxCsp(): Plugin {
  return {
    name: 'sandbox-csp',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/sandbox-worker.js', (_req, res, next) => {
        res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-eval'")
        next()
      })
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [codexVoice(), sandboxCsp(), react(), tailwindcss(), cloudflare()],
})
