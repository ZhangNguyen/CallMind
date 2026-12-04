import { OpenAIRealtimeWebRTC, RealtimeAgent, RealtimeSession, type RealtimeItem } from "@openai/agents/realtime";
import { COLOR_NAMES } from "../../shared/colors";
import type { CallEndInput, TranscriptEntry } from "../../shared/contracts";
import { useCart } from "../cart/store";
import { useLang } from "../i18n";
import { useStage } from "../shop/stage/store";
import { followCustomer } from "./language";
import { VOICE_INSTRUCTIONS } from "./prompt";
import { emptyUsage, useVoice } from "./store";
import { screenSummary } from "./screen";
import { setTapSession } from "./tap";
import { setEndCall } from "./tools/ui";
import { voiceTools } from "./tools/voice";

// Verified in node_modules/openai/resources/realtime/realtime.d.ts (RealtimeResponseUsage): `response.done` carries
// response.usage = { input_tokens, output_tokens, input_token_details: { audio_tokens, cached_tokens, ... }, output_token_details: { audio_tokens, text_tokens } }.
// cached_tokens is a subset of input_tokens. Every field is optional.
interface ResponseUsage {
	input_tokens?: number;
	output_tokens?: number;
	input_token_details?: { audio_tokens?: number; cached_tokens?: number };
	output_token_details?: { audio_tokens?: number };
}

function addUsage(u: ResponseUsage | undefined) {
	if (!u) return;
	useVoice.setState((v) => ({
		usage: {
			input: v.usage.input + (u.input_tokens ?? 0),
			cached: v.usage.cached + (u.input_token_details?.cached_tokens ?? 0),
			output: v.usage.output + (u.output_tokens ?? 0),
			audioIn: v.usage.audioIn + (u.input_token_details?.audio_tokens ?? 0),
			audioOut: v.usage.audioOut + (u.output_token_details?.audio_tokens ?? 0),
			responses: v.usage.responses + 1,
		},
	}));
}

const MAX_CALL_MS = 10 * 60 * 1000;

// The screen reaches the model as ONE system conversation item, replaced on every change (see docs/voice-tuning.md "Screen item (V3)").
// The instructions and tools are never sent again after connect, so the cached prompt prefix stays intact.
const SCREEN_PREFIX = "SCREEN NOW (what the customer sees; replaces any earlier SCREEN NOW):\n";
const SCREEN_DEBOUNCE_MS = 150;
let screenTimer: ReturnType<typeof setTimeout> | undefined;
let screenItemId: string | null = null;
let screenText = "";
let screenSeq = 0;
let screenStamp = "";
// Pushes the screen item now (no debounce); set while a call is live. A language change or a typed line must reach the model before its reply.
let pushNow: (() => void) | null = null;
// User items whose spoken transcript already moved the shop language: each is read once.
const langSeen = new Set<string>();

// No `language` hint: it forced Vietnamese transcripts of English speech. The prompt only primes the shop's vocabulary.
const TRANSCRIBE_PROMPT = `Fashion shop, Vietnamese or English. Colours: ${[...new Set(COLOR_NAMES.map((c) => c.vi))].join(", ")}. Sizes: S, M, L, XL. Clothes: áo thun, áo sơ mi, áo khoác, áo len, quần, váy, đầm, jumpsuit, đồ ngủ, đồ bơi, legging.`;

/** The last spoken customer line, once its transcript is final: the shop language follows it. Typed lines and tap notes are handled in sendText. */
function followSpoken(history: RealtimeItem[]) {
	const last = [...history].reverse().find((it) => it.type === "message" && it.role === "user");
	if (!last || last.type !== "message" || last.role !== "user" || langSeen.has(last.itemId)) return;
	for (const c of last.content) {
		if (c.type === "input_audio" && c.transcript?.trim()) {
			langSeen.add(last.itemId);
			followCustomer(c.transcript);
			return;
		}
	}
}

let session: RealtimeSession | null = null;
let transport: OpenAIRealtimeWebRTC | null = null;
let audioEl: HTMLAudioElement | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let posted = false;
const seenAt = new Map<string, number>();
let unsubscribe: (() => void) | null = null;
// Responses in flight and tools running: lets the test runner (bench/voice) wait until the voice is done.
let responding = 0;
let toolsRunning = 0;

/** Transcript = the SDK history's text messages; `at` is when each item was first seen. */
function fromHistory(history: RealtimeItem[]): TranscriptEntry[] {
	const out: TranscriptEntry[] = [];
	for (const it of history) {
		if (it.type !== "message" || it.role === "system") continue;
		const text = it.content
			.map((c) => ("text" in c && c.text) || ("transcript" in c && c.transcript) || "")
			.join(" ")
			.trim();
		if (!text || text.startsWith("SCREEN NOW")) continue;
		if (!seenAt.has(it.itemId)) seenAt.set(it.itemId, Date.now());
		out.push({ role: it.role, text, at: seenAt.get(it.itemId)! });
	}
	return out;
}

const body = (): CallEndInput => {
	const { transcript, toolLog, lastOrderCode } = useVoice.getState();
	return { transcript: transcript.slice(-500), toolLog: toolLog.slice(-300), ...(lastOrderCode ? { orderCode: lastOrderCode } : {}) };
};

/** Once per call; the beacon (pagehide) and the hang-up share the flag. */
function post(beacon: boolean) {
	const { callId } = useVoice.getState();
	if (posted || !callId) return;
	posted = true;
	const url = `/api/calls/${callId}/end`;
	if (beacon) navigator.sendBeacon(url, JSON.stringify(body()));
	else void fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body()), keepalive: true }).catch(() => {});
}

const onPageHide = () => post(true);

export async function startCall({ audioElement }: { audioElement: HTMLAudioElement }): Promise<void> {
	if (session) return;
	const voice = useVoice;
	voice.setState({ status: "connecting", error: null, callId: null, transcript: [], toolLog: [], lastOrderCode: null, caption: null, assistantDraft: "", muted: false, usage: emptyUsage });
	posted = false;
	seenAt.clear();
	langSeen.clear();

	let model: string;
	let voiceName: string;
	let connect: { apiKey: string; url?: string };
	if (import.meta.env.DEV) {
		// shortcut: dev has no OpenAI key, voice runs on the Codex quota via the vite plugin; no call row, so nothing is stored. Drop in production builds (dead code there).
		model = "gpt-realtime-2.1";
		voiceName = "marin";
		connect = { apiKey: "ek_codex", url: `${location.origin}/api/voice/codex-call` };
	} else {
		const res = await fetch("/api/voice/session", { method: "POST" }).catch(() => null);
		if (!res?.ok) {
			voice.setState({ status: "error", error: "paused" });
			return;
		}
		const s = (await res.json()) as { clientSecret: string; callId: string; model: string; voice: string };
		model = s.model;
		voiceName = s.voice;
		connect = { apiKey: s.clientSecret };
		voice.setState({ callId: s.callId });
	}

	audioEl = audioElement;
	audioEl.autoplay = true;
	transport = new OpenAIRealtimeWebRTC({ audioElement });
	const audioConfig = {
		audio: {
			input: {
				turnDetection: { type: "semantic_vad" as const, eagerness: "auto" as const, interruptResponse: true, createResponse: true },
				transcription: { model: "gpt-4o-transcribe", prompt: TRANSCRIBE_PROMPT },
			},
			output: { voice: voiceName },
		},
	};
	const agent = new RealtimeAgent({ name: "CallMind Stylist", instructions: VOICE_INSTRUCTIONS, tools: voiceTools });
	const s = new RealtimeSession(agent, {
		transport,
		model,
		// providerData is spread into the session payload sent at connect (openaiRealtimeBase._getMergedSessionConfig): retention_ratio 0.8 drops old turns in bigger batches, so the prompt cache survives longer.
		config: { ...audioConfig, providerData: { truncation: { type: "retention_ratio", retention_ratio: 0.8 } } },
	});
	session = s;

	s.on("history_updated", (history) => {
		followSpoken(history);
		const transcript = fromHistory(history);
		const last = transcript.at(-1);
		voice.setState({ transcript, caption: last ? { role: last.role, text: last.text, cut: false } : null, assistantDraft: "" });
	});
	s.transport.on("audio_transcript_delta", (e) => voice.setState((v) => ({ assistantDraft: v.assistantDraft + e.delta })));
	responding = 0;
	toolsRunning = 0;
	s.on("agent_tool_start", () => toolsRunning++);
	s.on("agent_tool_end", () => (toolsRunning = Math.max(0, toolsRunning - 1)));
	s.on("transport_event", (e) => {
		if (e.type === "response.created") responding++;
		else if (e.type === "response.done") {
			responding = Math.max(0, responding - 1);
			addUsage((e as unknown as { response?: { usage?: ResponseUsage } }).response?.usage);
		}
		if (e.type === "input_audio_buffer.speech_started") voice.setState({ status: "listening" });
		else if (e.type === "input_audio_buffer.speech_stopped") voice.setState({ status: "thinking" });
		// WebRTC plays audio on the media track, so the SDK's audio_start (WebSocket PCM only) never fires; these server events do.
		else if (e.type === "output_audio_buffer.started") voice.setState({ status: "speaking" });
		else if (e.type === "output_audio_buffer.stopped" || e.type === "output_audio_buffer.cleared") voice.setState({ status: "listening" });
	});
	s.on("error", () => {
		if (voice.getState().status === "connecting") voice.setState({ status: "error", error: "paused" });
	});

	try {
		await s.connect(connect);
	} catch {
		session = null;
		transport = null;
		voice.setState({ status: "error", error: "paused" });
		return;
	}
	voice.setState({ status: "listening" });
	useStage.setState({ callLive: true });
	// The voice sees the screen through one system item: create the new one, delete the previous one. Debounced, and only when the JSON changed.
	const pushScreen = () => {
		if (session !== s) return;
		const text = screenSummary();
		if (text === screenText) return;
		screenText = text;
		const prev = screenItemId;
		screenItemId = `scr_${screenStamp}_${++screenSeq}`;
		s.transport.sendEvent({
			type: "conversation.item.create",
			item: { id: screenItemId, type: "message", role: "system", content: [{ type: "input_text", text: SCREEN_PREFIX + text }] },
		});
		if (prev) s.transport.sendEvent({ type: "conversation.item.delete", item_id: prev });
	};
	const schedulePush = () => {
		clearTimeout(screenTimer);
		screenTimer = setTimeout(pushScreen, SCREEN_DEBOUNCE_MS);
	};
	screenStamp = Date.now().toString(36);
	screenSeq = 0;
	screenItemId = null;
	screenText = "";
	// `speak` is the screen item's first key: a language change goes out at once, not after the debounce.
	let lastLang = useLang.getState().lang;
	const offs = [
		useStage.subscribe(schedulePush),
		useCart.subscribe(schedulePush),
		useLang.subscribe((l) => {
			if (l.lang === lastLang) return;
			lastLang = l.lang;
			clearTimeout(screenTimer);
			pushScreen();
		}),
	];
	pushNow = () => {
		clearTimeout(screenTimer);
		pushScreen();
	};
	unsubscribe = () => offs.forEach((f) => f());
	// First screen item right now (no debounce), before the greeting, so the voice knows the screen from its first words.
	pushScreen();
	// The AI speaks first (spec: greets within ~1.5 s); the customer has not spoken yet, so greet in the shop language.
	s.transport.sendEvent({
		type: "response.create",
		response: { instructions: `Greet the customer in one short, warm sentence in ${useLang.getState().lang === "en" ? "English" : "Vietnamese"}: you are the CallMind stylist, ask what they would like to wear today.` },
	});
	setTapSession({ active: () => session === s, sendText });
	setEndCall(() => void endCall("end_call"));
	addEventListener("pagehide", onPageHide);
	timer = setTimeout(() => void endCall("timeout"), MAX_CALL_MS);
}

export async function endCall(_reason?: string): Promise<void> {
	if (!session) return;
	const s = session;
	session = null;
	unsubscribe?.();
	unsubscribe = null;
	pushNow = null;
	clearTimeout(screenTimer);
	screenItemId = null;
	screenText = "";
	clearTimeout(timer);
	removeEventListener("pagehide", onPageHide);
	setTapSession(null);
	setEndCall(null);
	useStage.setState({ callLive: false });
	useVoice.setState({ status: "ending" });
	s.close();
	post(false);
	transport = null;
	audioEl = null;
	useVoice.setState({ status: "ended" });
}

/** True while the voice is speaking, a response is being made, or a tool (incl. the agent) runs. */
export const isBusy = (): boolean => !!session && (responding > 0 || toolsRunning > 0 || useVoice.getState().status === "speaking");

/** Typed line and tap notes: a user message that makes the voice respond. */
export function sendText(text: string): void {
	// The shop language follows the customer's words (not tap notes), and the screen item says so before the line is sent.
	if (!text.startsWith("(khách chạm")) followCustomer(text);
	pushNow?.();
	session?.transport.sendMessage(text, {});
}

export function setMuted(muted: boolean): void {
	session?.mute(muted);
	useVoice.setState({ muted });
}

/** For the orb levels: the mic track on the peer connection, the remote stream on the audio element. */
export function getStreams(): { mic: MediaStream | null; ai: MediaStream | null } {
	const track = transport?.connectionState.peerConnection?.getSenders().find((x) => x.track?.kind === "audio")?.track;
	return { mic: track ? new MediaStream([track]) : null, ai: (audioEl?.srcObject as MediaStream | null) ?? null };
}
