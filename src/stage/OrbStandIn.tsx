/** Stand-in for the voice orb (the canvas orb is Task 28): soft ink mist that drifts and breathes. */
export function OrbStandIn() {
	return (
		<svg viewBox="0 0 120 120" className="cm-orb size-24 overflow-visible md:size-28" aria-hidden="true">
			<style>{`
				.cm-orb .breathe { transform-origin: 60px 60px; animation: cm-orb-breathe 4.8s ease-in-out infinite; }
				.cm-orb .swirl { transform-origin: 60px 60px; animation: cm-orb-spin var(--t) linear infinite; }
				@keyframes cm-orb-breathe { 50% { transform: scale(1.035); } }
				@keyframes cm-orb-spin { to { transform: rotate(var(--turn, 360deg)); } }
				@media (prefers-reduced-motion: reduce) { .cm-orb .breathe, .cm-orb .swirl { animation: none; } }
			`}</style>
			<defs>
				<radialGradient id="cm-orb-body" cx="50%" cy="40%" r="65%">
					<stop offset="0" stopColor="#5a5653" />
					<stop offset="0.6" stopColor="var(--color-ink)" />
					<stop offset="1" stopColor="#000" />
				</radialGradient>
				<radialGradient id="cm-orb-shine" cx="40%" cy="26%" r="40%">
					<stop offset="0" stopColor="#fff" stopOpacity="0.28" />
					<stop offset="1" stopColor="#fff" stopOpacity="0" />
				</radialGradient>
				<filter id="cm-orb-blur" x="-50%" y="-50%" width="200%" height="200%">
					<feGaussianBlur stdDeviation="7" />
				</filter>
				<clipPath id="cm-orb-clip">
					<circle cx="60" cy="60" r="44" />
				</clipPath>
			</defs>
			<ellipse cx="60" cy="112" rx="28" ry="4" fill="var(--color-ink)" opacity="0.1" />
			<g className="breathe">
				<circle cx="60" cy="60" r="44" fill="url(#cm-orb-body)" />
				{/* blurred light clouds turning at different speeds and directions read as slow, soft motion */}
				<g clipPath="url(#cm-orb-clip)" filter="url(#cm-orb-blur)">
					<g className="swirl" style={{ "--t": "14s" } as React.CSSProperties}>
						<ellipse cx="42" cy="44" rx="34" ry="18" fill="#fff" opacity="0.6" />
					</g>
					<g className="swirl" style={{ "--t": "19s", "--turn": "-360deg" } as React.CSSProperties}>
						<ellipse cx="80" cy="74" rx="28" ry="16" fill="#d6d1cc" opacity="0.5" />
					</g>
					<g className="swirl" style={{ "--t": "25s" } as React.CSSProperties}>
						<circle cx="58" cy="92" r="22" fill="#9c968f" opacity="0.6" />
					</g>
				</g>
				<circle cx="60" cy="60" r="44" fill="url(#cm-orb-shine)" />
			</g>
		</svg>
	);
}
