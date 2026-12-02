import { create } from "zustand";
import type { ToolLogEntry, TranscriptEntry } from "../../shared/contracts";

export type VoiceStatus = "idle" | "connecting" | "listening" | "thinking" | "speaking" | "ending" | "ended" | "error";

export interface VoiceState {
	status: VoiceStatus;
	error: string | null;
	callId: string | null;
	muted: boolean;
	/** Tap notes stay here as user lines starting with "(khách chạm:"; captions skip them, the admin shows them. */
	transcript: TranscriptEntry[];
	/** Data only: sent on hang-up and shown in the admin, never rendered in the shop. */
	toolLog: ToolLogEntry[];
	lastOrderCode: string | null;
	// Display fields: written by the live session and the replay, read by the orb and captions.
	levels: { user: number; ai: number };
	caption: { role: "user" | "assistant"; text: string; cut: boolean } | null;
	/** The stylist's current sentence while it streams. */
	assistantDraft: string;
}

export const initialVoice: VoiceState = {
	status: "idle",
	error: null,
	callId: null,
	muted: false,
	transcript: [],
	toolLog: [],
	lastOrderCode: null,
	levels: { user: 0, ai: 0 },
	caption: null,
	assistantDraft: "",
};

export const useVoice = create<VoiceState>(() => initialVoice);
