# Voice tuning

Verified against `@openai/agents-realtime` 0.23 (`node_modules/@openai/agents-realtime/dist/*.d.ts`).

## SDK names (verified)

- Config is camelCase: `config.audio.input.turnDetection`, `config.audio.input.transcription`, `config.audio.output.voice` (`clientMessages.d.ts`). The turn detection type also accepts snake_case keys.
- Turn detection: `{ type: 'semantic_vad' | 'server_vad', eagerness: 'auto' | 'low' | 'medium' | 'high', interruptResponse, createResponse, silenceDurationMs, threshold, ... }`.
- Transcription: `{ model: 'gpt-4o-transcribe', language, prompt, ... }` (`language` is an ISO-639-1 hint).
- Own audio element: `new OpenAIRealtimeWebRTC({ audioElement })`, passed as `RealtimeSession` option `transport`. `connect({ apiKey, url? })`; `url` overrides the SDP endpoint (used by the dev Codex route).
- Remote audio: the transport sets `audioElement.srcObject` to the remote stream. Mic track: `transport.connectionState.peerConnection.getSenders()`.
- Session events (`realtimeSessionEvents.d.ts`): `history_updated` (full history), `history_added`, `audio_start`, `audio_stopped`, `audio_interrupted`, `transport_event`, `error`, `agent_tool_start/end`.
- Over WebRTC `audio_start`/`audio_stopped` never fire (they come from WebSocket PCM chunks). Speaking state uses raw `transport_event` `output_audio_buffer.started` / `.stopped` / `.cleared` instead (measured 2026-12-02 on the Codex route).
- User speech started / stopped: no dedicated event; read the raw server events in `transport_event` (`input_audio_buffer.speech_started`, `input_audio_buffer.speech_stopped`).
- Assistant transcript deltas: `session.transport.on('audio_transcript_delta', { itemId, delta, responseId })` (not on the session itself).
- User transcript: appears in `history_updated` as an `input_audio` content with `transcript` once transcription completes.

## Turn detection

Current: `semantic_vad`, eagerness `auto`, `interruptResponse: true`. Spike notes go below.

## Voice choice

Current: `marin` (dev) / `VOICE_NAME` (prod). Alternative: `cedar`.

## Language hint

Current: transcription `language` = UI language. Decide after the spike whether to keep it (spec 7.3).

## Spike results (owner)

(empty)

## Voice-led flow (task 27c)

The realtime model (gpt-realtime) is now the sales assistant: it answers every turn itself (`createResponse: true`), drives the screen with its own tools (`open_item`, `change_color`, `show_more`, `highlight_product`, `end_call`) and hands everything else to the text agent (luna, `brain.ts`) through `ask_agent`, saying a short holding line first. Its instructions carry a "Screen now" section (`screen.ts`) re-sent with `session.update` (debounced 250 ms) whenever the stage or the bag changes, so it can lead the conversation from what the customer sees. The agent receives `REQUEST (from the stylist)` plus the STAGE snapshot and returns `{ results }` or `{ cannot: true }`; it cannot end the call. Typed lines and tap notes go in as user messages that trigger a response.

## Screen item (V3)

The static instructions (`VOICE_INSTRUCTIONS`) and the tools are sent once at connect and never again (no `updateSessionConfig` after connect: it would rebuild the session and bust the prompt cache). What the customer sees goes in as ONE system conversation item, "SCREEN NOW ..." + the `screenSummary()` JSON, replaced on every change.

Chosen mechanism: raw `transport.sendEvent` in `session.ts`, `conversation.item.create` (new item with a client `id`, role `system`) followed by `conversation.item.delete` of the previous id. Debounced 150 ms, pushed only when the JSON text changed, first push right after `connect()` before the greeting `response.create`. Ids are `scr_<base36 start time>_<n>` (about 16 chars, unique per call, under the 32 limit).

Why not `session.updateHistory`: it diffs against the SDK's server-confirmed history (`resetHistory` in `openaiRealtimeBase.js`) and tracks pending requests itself, so two changes inside one round trip depend on acknowledgements; the raw pair is two plain events with ids we control. The SDK history still stays in step: the transport turns the server's `conversation.item.added/created` and `conversation.item.deleted` echoes into `item_update` / `item_deleted` (`realtimeSession.js`), so `session.history` shows the single current item. `fromHistory` skips `role: "system"` (and, defensively, any text starting "SCREEN NOW"), so captions and the posted transcript never show it.

Verified in the installed types (2026-12-03):
- `RealtimeClientMessage` is `{ type: string; [key: string]: any }` (`clientMessages.d.ts`), so `transport.sendEvent` carries any client event.
- `ConversationItemCreateEvent.item` is a `ConversationItem`; `RealtimeConversationItemSystemMessage` allows `role: "system"`, `type: "message"` and "id ... may be provided by the client" (`openai/resources/realtime/realtime.d.ts`). No role restriction is stated, so no fallback to role `user` was needed. If the live smoke shows the server rejecting a system item, switch the role to `user` and keep the "SCREEN NOW" prefix (`fromHistory` already skips those texts).
- Truncation: `RealtimeSessionConfig` has no `truncation` field, but `providerData` is spread into the session payload by `_getMergedSessionConfig` (`openaiRealtimeBase.js`) and it is part of the initial config sent at connect. So `config.providerData = { truncation: { type: "retention_ratio", retention_ratio: 0.8 } }` in the `RealtimeSession` options is set once at connect; no raw `session.update` (which could drop the audio config) is needed. `RealtimeTruncationRetentionRatio` = `{ type: "retention_ratio", retention_ratio, token_limits? }`.

Not verifiable without the owner's dev server (Task V3 step 3): that the Codex dev route accepts a client system item, that the server really applies `truncation` from the initial update, and the count of system items in `session.history` after several screen changes.
