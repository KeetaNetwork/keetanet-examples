import type { Mood } from './protocol';

const BODY: { [M in Mood]: string } = {
	happy: '#6fd6a0',
	content: '#7fb8ff',
	hungry: '#ffbf5e',
	bored: '#b3a8f5',
	starving: '#ff8b8b',
	ran_away: '#d6d6d6'
};

function Eyes({ mood }: { mood: Mood }) {
	switch (mood) {
		case 'happy':
			return(<g fill="none" stroke="#1d2433" stroke-width="5" stroke-linecap="round">
				<path d="M70 104 q10 -12 20 0" />
				<path d="M110 104 q10 -12 20 0" />
			</g>);
		case 'bored':
			return(<g stroke="#1d2433" stroke-width="5" stroke-linecap="round">
				<path d="M70 104 h20" />
				<path d="M110 104 h20" />
			</g>);
		case 'starving':
			return(<g fill="none" stroke="#1d2433" stroke-width="5" stroke-linecap="round">
				<path d="M70 98 q10 12 20 0" />
				<path d="M110 98 q10 12 20 0" />
			</g>);
		case 'content':
		case 'hungry':
		case 'ran_away':
			return(<g class="pet-blink">
				<circle cx="80" cy="102" r="8" fill="#1d2433" />
				<circle cx="120" cy="102" r="8" fill="#1d2433" />
				<circle cx="83" cy="99" r="2.5" fill="#fff" />
				<circle cx="123" cy="99" r="2.5" fill="#fff" />
			</g>);
	}
}

function Mouth({ mood }: { mood: Mood }) {
	switch (mood) {
		case 'happy':
			return(<path d="M84 122 q16 18 32 0 z" fill="#1d2433" />);
		case 'content':
			return(<path d="M88 124 q12 10 24 0" fill="none" stroke="#1d2433" stroke-width="4" stroke-linecap="round" />);
		case 'hungry':
			return(<ellipse cx="100" cy="128" rx="8" ry="10" fill="#1d2433" />);
		case 'bored':
			return(<path d="M90 128 h20" stroke="#1d2433" stroke-width="4" stroke-linecap="round" />);
		case 'starving':
		case 'ran_away':
			return(<path d="M88 132 q12 -10 24 0" fill="none" stroke="#1d2433" stroke-width="4" stroke-linecap="round" />);
	}
}

export function Pet({ mood, animation, className = 'size-56', label }: { mood: Mood; animation?: string | undefined; className?: string; label?: string }) {
	if (mood === 'ran_away') {
		return(<svg viewBox="0 0 200 200" class={className} role="img" aria-label={label ?? 'An empty bed: your pet ran away'}>
			<ellipse cx="100" cy="170" rx="70" ry="12" fill="#1d2433" opacity="0.08" />
			<path d="M40 165 q60 -40 120 0 z" fill="#e8dccb" />
			<path d="M100 150 q-4 -22 6 -36" fill="none" stroke="#6b9b5e" stroke-width="4" stroke-linecap="round" />
			<ellipse cx="114" cy="112" rx="12" ry="6" transform="rotate(-30 114 112)" fill="#8cc47c" />
		</svg>);
	}
	return(<svg viewBox="0 0 200 200" class={`${className} overflow-visible`} role="img" aria-label={label ?? `Your pet looks ${mood}`}>
		<ellipse cx="100" cy="180" rx="52" ry="8" fill="#1d2433" opacity="0.12" class="pet-shadow" />
		<g class={`pet-body pet-${mood} ${animation ?? ''}`}>
			<path d="M100 40 q4 -16 0 -26" fill="none" stroke="#5b8f4e" stroke-width="5" stroke-linecap="round" />
			<ellipse cx="114" cy="16" rx="14" ry="7" transform="rotate(-25 114 16)" fill="#8cc47c" />
			<ellipse cx="86" cy="20" rx="10" ry="5" transform="rotate(25 86 20)" fill="#a5d694" />
			<ellipse cx="76" cy="172" rx="14" ry="8" fill={BODY[mood]} filter="brightness(0.9)" />
			<ellipse cx="124" cy="172" rx="14" ry="8" fill={BODY[mood]} filter="brightness(0.9)" />
			<path d="M100 40 C145 40 168 85 168 120 C168 158 138 174 100 174 C62 174 32 158 32 120 C32 85 55 40 100 40 Z" fill={BODY[mood]} />
			<ellipse cx="100" cy="142" rx="40" ry="24" fill="#fff" opacity="0.35" />
			<ellipse cx="68" cy="122" rx="9" ry="5" fill="#ff7aa2" opacity={mood === 'happy' || mood === 'content' ? 0.55 : 0.2} />
			<ellipse cx="132" cy="122" rx="9" ry="5" fill="#ff7aa2" opacity={mood === 'happy' || mood === 'content' ? 0.55 : 0.2} />
			<Eyes mood={mood} />
			<Mouth mood={mood} />
			{mood === 'starving' && <path d="M146 72 q6 10 0 14 q-6 -4 0 -14 z" fill="#7fc3ff" />}
		</g>
		{animation === 'pet-eat' && <g class="pet-food">
			<circle cx="100" cy="0" r="9" fill="#d98b3a" />
			<circle cx="96" cy="-3" r="2.5" fill="#f2c08a" />
		</g>}
		{animation === 'pet-train' && <g class="pet-weight">
			<rect x="58" y="22" width="84" height="7" rx="3.5" fill="#5a6378" />
			<rect x="46" y="10" width="14" height="31" rx="4" fill="#1d2433" />
			<rect x="140" y="10" width="14" height="31" rx="4" fill="#1d2433" />
		</g>}
		{animation === 'pet-level' && <g class="pet-sparkles" fill="#ffc93c">
			<path d="M30 60 l5 12 l12 5 l-12 5 l-5 12 l-5 -12 l-12 -5 l12 -5 z" />
			<path d="M170 40 l4 9 l9 4 l-9 4 l-4 9 l-4 -9 l-9 -4 l9 -4 z" />
			<path d="M160 140 l3 7 l7 3 l-7 3 l-3 7 l-3 -7 l-7 -3 l7 -3 z" />
		</g>}
	</svg>);
}
