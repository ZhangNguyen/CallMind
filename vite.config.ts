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
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [codexVoice(), react(), tailwindcss(), cloudflare()],
})
