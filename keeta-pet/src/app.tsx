import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { Pet } from './pet';
import { type CallStep, type PetView, type Skill, SKILLS } from './protocol';
import {
	type ActionName,
	account,
	act,
	balance,
	busy,
	connect,
	detection,
	disconnect,
	funding,
	fundingWUSD,
	getTokens,
	getWUSD,
	info,
	infoError,
	lastAction,
	locked,
	notice,
	now,
	pet,
	pets,
	receipts,
	start,
	wrongNetwork,
	wusdBalance
} from './state';

const KTA_DECIMALS = 18;
const MAX_STAT = 100_000;
// The contract's rules (contracts/keeta-pet): what a pet needs to train, and how its experience allowance refills.
const TRAIN_MIN_FULLNESS = 20_000;
const TRAIN_MIN_HAPPINESS = 20_000;
const TRAIN_XP = 30;
const XP_PER_DAY = 180;
const SECONDS_PER_XP = 24 * 60 * 60 / XP_PER_DAY;
const XP_ALLOWANCE_MAX = 2 * XP_PER_DAY;

function formatAtomic(atomic: string, decimalPlaces = KTA_DECIMALS, maxFraction = 6): string {
	const digits = atomic.replace(/^-/u, '').padStart(decimalPlaces + 1, '0');
	const whole = digits.slice(0, digits.length - decimalPlaces);
	const fraction = digits.slice(digits.length - decimalPlaces, digits.length - decimalPlaces + maxFraction).replace(/0+$/u, '');
	return(`${atomic.startsWith('-') ? '-' : ''}${whole}${fraction ? `.${fraction}` : ''}`);
}

function short(address: string): string {
	return(address.length > 24 ? `${address.slice(0, 12)}...${address.slice(-6)}` : address);
}

function age(seconds: number): string {
	if (seconds < 60) {
		return(`${seconds}s`);
	}
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) {
		return(`${minutes}m`);
	}
	const hours = Math.floor(minutes / 60);
	return(hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`);
}

const MOOD_TEXT: { [M in PetView['mood']]: string } = {
	happy: 'Happy',
	content: 'Content',
	hungry: 'Hungry',
	bored: 'Bored',
	starving: 'Starving',
	ran_away: 'Ran away'
};

const SKILL_TEXT: { [S in Skill]: { name: string; about: string; bar: string }} = {
	strength: { name: 'Strength', about: 'Lifts, pushes and wrestles', bar: 'bg-strength' },
	agility: { name: 'Agility', about: 'Runs, jumps and dodges', bar: 'bg-agility' },
	smarts: { name: 'Smarts', about: 'Solves puzzles and learns tricks', bar: 'bg-smarts' }
};

const ACTION_TEXT: { [A in ActionName]: string } = {
	adopt: 'Adopt',
	feed: 'Feed',
	play: 'Play',
	train: 'Train'
};

const STEPS: { step: CallStep; label: string }[] = [
	{ step: 'preparing', label: 'Dry run by a representative, and your block' },
	{ step: 'signing-block', label: 'Approve the call in your wallet' },
	{ step: 'publishing', label: 'Sequencer orders it; representatives run it and vote' }
];

function Spinner({ className = 'size-4' }: { className?: string }) {
	return(<span class={`inline-block animate-spin rounded-full border-2 border-current border-r-transparent ${className}`} role="status" aria-label="Working" />);
}

interface ButtonProps {
	children: ComponentChildren
	onClick?: () => unknown
	variant?: 'brand' | 'secondary'
	loading?: boolean
	disabled?: boolean
	type?: 'button' | 'submit'
	fullWidth?: boolean
	title?: string | undefined
	className?: string
}

function Button({ variant = 'secondary', loading = false, disabled = false, type = 'button', fullWidth = false, children, className = '', title, onClick }: ButtonProps) {
	const tone = variant === 'brand'
		? 'bg-brand text-white hover:bg-brand-hover'
		: 'border border-border-default bg-surface-card text-text-primary hover:bg-surface-hover';
	return(<button
		type={type}
		title={title}
		onClick={onClick}
		disabled={disabled || loading}
		class={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${tone} ${fullWidth ? 'w-full' : ''} ${className}`}
	>
		{loading && <Spinner />}
		{children}
	</button>);
}

function Tag({ children, tone = 'neutral' }: { children: ComponentChildren; tone?: 'neutral' | 'brand' | 'gold' }) {
	const colors = { neutral: 'bg-surface-hover text-text-secondary', brand: 'bg-status-bg-focus text-text-focus', gold: 'bg-gold/20 text-gold-text' };
	return(<span class={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ${colors[tone]}`}>{children}</span>);
}

function Card({ children, className = '' }: { children: ComponentChildren; className?: string }) {
	return(<div class={`rounded-xl border border-border-subtle bg-surface-card p-5 shadow-card ${className}`}>{children}</div>);
}

function Overline({ children }: { children: ComponentChildren }) {
	return(<h2 class="text-xs font-semibold uppercase tracking-wider text-text-secondary">{children}</h2>);
}

function Muted({ children, small = false }: { children: ComponentChildren; small?: boolean }) {
	return(<p class={small ? 'text-xs text-text-tertiary' : 'text-sm text-text-secondary'}>{children}</p>);
}

// An explorer, when one is named (VITE_PET_EXPLORER_URL): its page for an account, contract or token.
const EXPLORER: unknown = import.meta.env['VITE_PET_EXPLORER_URL'];
type ExplorerKind = 'account' | 'storage' | 'token';

// The address, shortened, with the whole of it on hover; a link to the explorer's page for it, when there is one.
function ExplorerLink({ address, kind = 'account' }: { address: string; kind?: ExplorerKind }) {
	const label = <span class="font-mono text-xs" title={address}>{short(address)}</span>;
	if (typeof EXPLORER !== 'string' || EXPLORER === '') {
		return(label);
	}
	return(<a class="text-text-focus hover:underline" href={`${EXPLORER.replace(/\/+$/u, '')}/${kind}/${address}`} target="_blank" rel="noreferrer">{label}</a>);
}

/** WUSD, as people read it: "1.5". */
function wusdAmount(atomic: string | bigint): string {
	return(formatAtomic(atomic.toString(), info.value?.wusd.decimalPlaces ?? 6, 2));
}

function Header() {
	const owner = account.value;
	return(<header class="border-b border-border-subtle bg-surface-card">
		<div class="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-4 py-3">
			<div class="flex items-center gap-3">
				<h1 class="text-lg font-bold">Keeta Pet</h1>
				<Tag>test network</Tag>
			</div>
			<div class="flex flex-wrap items-center gap-3 text-sm text-text-secondary">
				{owner && balance.value && <span>{formatAtomic(balance.value.atomicAmount, balance.value.decimalPlaces, 4)} KTA</span>}
				{owner && wusdBalance.value !== undefined && <span>{wusdAmount(wusdBalance.value)} WUSD</span>}
				{owner && <Button loading={funding.value} onClick={getTokens}>Get KTA</Button>}
				{owner && <Button loading={fundingWUSD.value} onClick={getWUSD}>Get WUSD</Button>}
				{owner
					? <>
						<span class="font-mono text-xs" title={owner}>{short(owner)}</span>
						<Button onClick={disconnect}>Disconnect</Button>
					</>
					: detection.value === 'ready' && <Button variant="brand" onClick={connect}>Connect wallet</Button>}
			</div>
		</div>
	</header>);
}

function Meter({ label, detail, percent, bar }: { label: string; detail: string; percent: number; bar: string }) {
	return(<div class="flex flex-col gap-1.5">
		<div class="flex justify-between text-sm">
			<span class="font-medium">{label}</span>
			<span class="text-text-secondary">{detail}</span>
		</div>
		<div class="h-2.5 overflow-hidden rounded-full bg-surface-hover" role="progressbar" aria-label={label} aria-valuenow={Math.round(percent)} aria-valuemin={0} aria-valuemax={100}>
			<div class={`h-full rounded-full transition-[width] duration-700 ${bar}`} style={{ width: `${Math.max(0, Math.min(100, percent))}%` }} />
		</div>
	</div>);
}

function Stat({ label, value }: { label: string; value: number }) {
	const percent = Math.round(value / (MAX_STAT / 100));
	const bar = percent >= 50 ? 'bg-success' : percent >= 25 ? 'bg-warning' : 'bg-error';
	return(<Meter label={label} detail={`${percent}%`} percent={percent} bar={bar} />);
}

function Experience({ view }: { view: PetView }) {
	const top = view.next_level_xp === view.level_xp;
	const into = view.xp - view.level_xp;
	const span = view.next_level_xp - view.level_xp;
	return(<Meter
		label={`Level ${view.level}`}
		detail={top ? `${view.xp.toLocaleString()} XP, the top level` : `${into} / ${span} XP to level ${view.level + 1}`}
		percent={top ? 100 : (into / span) * 100}
		bar="bg-brand"
	/>);
}

function Progress() {
	const current = busy.value;
	if (!current) {
		return(null);
	}
	const index = STEPS.findIndex(entry => entry.step === current.step);
	return(<div class="flex flex-col gap-2 rounded-lg bg-surface-app p-4" aria-live="polite">
		{STEPS.map((entry, position) => <div key={entry.step} class="flex items-center gap-3 text-sm">
			{position < index
				? <span class="flex size-5 items-center justify-center rounded-full bg-success text-xs text-white">&#10003;</span>
				: position === index
					? <Spinner className="size-5 text-brand" />
					: <span class="size-5 rounded-full border border-border-default" />}
			<span class={position <= index ? 'text-text-primary' : 'text-text-tertiary'}>{entry.label}</span>
		</div>)}
		{current.prepared && <Muted small>
			Your block {current.prepared.funds.map(fund => `sends ${wusdAmount(fund.amount)} WUSD to the pet contract (which pays the shop contract and buys the meal from it), `).join('')}pays the
			sequencer {formatAtomic(current.prepared.fee)} KTA to order the call, then calls the pet contract with up
			to {Number(current.prepared.gasLimit).toLocaleString()} gas (the dry run used {Number(current.prepared.gasUsed).toLocaleString()}).
		</Muted>}
	</div>);
}

const ANIMATIONS: { [A in ActionName | 'level-up']: string } = {
	adopt: 'pet-hatch',
	feed: 'pet-eat',
	play: 'pet-jump',
	train: 'pet-train',
	'level-up': 'pet-level'
};

function useAnimation(): string | undefined {
	const [animation, setAnimation] = useState<string>();
	const action = lastAction.value;
	useEffect(() => {
		if (!action) {
			return;
		}
		setAnimation(ANIMATIONS[action.action]);
		const timer = setTimeout(() => setAnimation(undefined), 1_600);
		return(() => clearTimeout(timer));
	}, [action]);
	return(animation);
}

function Adopt({ ranAway }: { ranAway?: PetView }) {
	const [name, setName] = useState('');
	const working = busy.value !== undefined;
	return(<div class="flex flex-col items-center gap-5 text-center">
		{ranAway
			? <>
				<Pet mood="ran_away" />
				<h2 class="text-lg font-semibold">{ranAway.name} ran away</h2>
				<Muted>Nobody fed {ranAway.name} for too long, and it left at level {ranAway.level}. Adopt a new pet, and keep this one fed.</Muted>
			</>
			: <>
				<Pet mood="content" />
				<h2 class="text-lg font-semibold">Adopt a pet</h2>
				<Muted>Your pet lives in a contract on the Keeta network. It gets hungry and bored as time passes, even when this page is closed. Care for it and train it to climb the scoreboard.</Muted>
			</>}
		<form class="flex w-full max-w-sm gap-2" onSubmit={event => {
			event.preventDefault();
			void act('adopt', name);
		}}>
			<input
				class="min-w-0 flex-1 rounded-lg border border-border-default bg-surface-app px-3 py-2 text-text-primary outline-none focus:border-border-focus"
				placeholder="Name your pet"
				maxLength={24}
				value={name}
				onInput={event => setName(event.currentTarget.value)}
				disabled={working}
			/>
			<Button type="submit" variant="brand" disabled={working || name.trim() === ''} loading={busy.value?.action === 'adopt'}>Adopt</Button>
		</form>
		<Progress />
	</div>);
}

// The experience the pet may still earn, as of now: the view's figure is as of when it was read.
function allowance(view: PetView): number {
	const refillingFrom = view.xp_allowance_full_at - XP_ALLOWANCE_MAX * SECONDS_PER_XP;
	return(Math.max(0, Math.min(XP_ALLOWANCE_MAX, Math.floor((now.value - refillingFrom) / SECONDS_PER_XP))));
}

// Why the pet cannot train now, if it cannot; the contract refuses the same.
function trainingBlocked(view: PetView): string | undefined {
	const wait = view.train_ready_at - now.value;
	if (wait > 0) {
		return(allowance(view) < TRAIN_XP ? `It has earned all the experience it can for now: it can train again in ${age(wait)}.` : `Resting: it can train again in ${age(wait)}.`);
	}
	if (view.fullness < TRAIN_MIN_FULLNESS) {
		return('Too hungry to train: feed it first.');
	}
	if (view.happiness < TRAIN_MIN_HAPPINESS) {
		return('Too bored to train: play with it first.');
	}
	return(undefined);
}

function Skills({ view }: { view: PetView }) {
	const blocked = trainingBlocked(view);
	const working = busy.value !== undefined;
	return(<div class="flex flex-col gap-4">
		<div class="flex items-baseline justify-between gap-2">
			<Overline>Skills</Overline>
			<span class="text-xs text-text-tertiary">each grows to {view.skill_cap} at level {view.level}</span>
		</div>
		<ul class="flex flex-col gap-3">
			{SKILLS.map(skill => {
				const value = view.skills[skill];
				const capped = value >= view.skill_cap;
				const text = SKILL_TEXT[skill];
				return(<li key={skill} class="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1">
					<Meter label={text.name} detail={`${value} / ${view.skill_cap}`} percent={(value / view.skill_cap) * 100} bar={text.bar} />
					<Button
						className="row-span-2"
						disabled={working || blocked !== undefined || capped}
						loading={busy.value?.action === 'train' && busy.value.skill === skill}
						title={capped ? `${text.name} is as high as level ${view.level} allows: level up to train it further` : blocked}
						onClick={async () => await act('train', skill)}
					>
						Train
					</Button>
					<span class="text-xs text-text-tertiary">{capped ? 'At its cap: level up to train it further' : text.about}</span>
				</li>);
			})}
		</ul>
		<Muted small>
			{blocked ?? (view.mood === 'happy' ? 'Ready, and happy: it learns 2 points a session.' : 'Ready. A happy pet (fed and cheerful) learns twice as fast.')}
			{' '}A session takes some fullness and happiness, earns 30 XP, and needs a minute's rest after.
		</Muted>
	</div>);
}

function PetHome({ view }: { view: PetView }) {
	const animation = useAnimation();
	const working = busy.value !== undefined;
	const price = info.value?.mealPrice;
	const canPay = price !== undefined && (wusdBalance.value ?? 0n) >= BigInt(price);
	return(<div class="flex flex-col gap-6">
		<div class="flex flex-col items-center gap-2">
			<div class="relative flex h-60 items-end justify-center">
				<Pet mood={view.mood} animation={animation} />
				<span class="absolute right-0 top-2 flex size-14 flex-col items-center justify-center rounded-full bg-brand text-white shadow-card" title={`Level ${view.level}`}>
					<span class="text-[10px] font-semibold uppercase leading-none">Level</span>
					<span class="text-xl font-bold leading-tight">{view.level}</span>
				</span>
			</div>
			<h2 class="text-2xl font-bold">{view.name}</h2>
			<div class="flex flex-wrap items-center justify-center gap-2">
				<Tag tone="brand">{MOOD_TEXT[view.mood]}</Tag>
				<span class="text-sm text-text-secondary">{age(view.age_seconds)} old, {view.meals} meals, {view.plays} games, {view.trainings} training sessions</span>
			</div>
		</div>
		<Experience view={view} />
		<div class="grid gap-4 sm:grid-cols-2">
			<Stat label="Fullness" value={view.fullness} />
			<Stat label="Happiness" value={view.happiness} />
		</div>
		<div class="grid gap-3 sm:grid-cols-2">
			<Button variant="brand" fullWidth disabled={working} loading={busy.value?.action === 'feed'} onClick={async () => await act('feed')}>
				Feed{price ? ` (${wusdAmount(price)} WUSD)` : ''}
			</Button>
			<Button fullWidth disabled={working || view.fullness < MAX_STAT / 10} loading={busy.value?.action === 'play'} onClick={async () => await act('play')}>
				Play
			</Button>
		</div>
		<Muted small>
			A meal earns 10 XP (nothing when it is already full), a game 20 and a training session 30, up to {XP_PER_DAY} XP a
			day: the allowance refills all the time and holds two days, so checking in once a day is enough.
			{' '}{view.name} can earn {allowance(view)} XP now{view.xp_allowance_full_at > now.value ? `, and its allowance is full in ${age(view.xp_allowance_full_at - now.value)}` : ', its allowance is full'}.
		</Muted>
		{!canPay && <Muted>
			Meals are paid in WUSD, a test stablecoin. Use "Get WUSD" to receive some.
		</Muted>}
		<div class="border-t border-border-subtle pt-5">
			<Skills view={view} />
		</div>
		<Progress />
		<Muted small>
			Each action is a contract call in one block your wallet signs: the meal's WUSD (to feed), the sequencer's fee in KTA if it charges one, and the call. The pet contract calls the shop contract to buy each meal; representatives run both and vote on the outcome.
		</Muted>
	</div>);
}

function Gate({ title, children }: { title: string; children?: ComponentChildren }) {
	return(<div class="flex flex-col items-center gap-4 py-6 text-center">
		<Pet mood="bored" />
		<h2 class="text-lg font-semibold">{title}</h2>
		{children}
	</div>);
}

function Main() {
	if (infoError.value) {
		return(<Gate title="The pet server is offline"><Muted>{infoError.value}</Muted></Gate>);
	}
	if (detection.value === 'detecting' || info.value === undefined) {
		return(<div class="flex justify-center py-24"><Spinner className="size-8 text-brand" /></div>);
	}
	if (detection.value === 'unavailable') {
		return(<Gate title="Keeta Wallet not found">
			<Muted>
				Install the Keeta Wallet extension (a build with keeta_signBlocks) and reload this page.
				{location.protocol === 'http:' && ' On an http page like this one, load the development build that "make up" builds: the production build only runs on https sites.'}
			</Muted>
		</Gate>);
	}
	if (!account.value) {
		return(<div class="flex flex-col items-center gap-4 py-6 text-center">
			<Pet mood="happy" />
			<h2 class="text-lg font-semibold">A pet that lives on Keeta</h2>
			<Muted>Connect your wallet to adopt, feed, play with and train a pet run by a Keeta smart contract.</Muted>
			<Button variant="brand" onClick={connect}>Connect wallet</Button>
		</div>);
	}
	if (locked.value) {
		return(<Gate title="Your wallet is locked"><Muted>Unlock Keeta Wallet to continue.</Muted></Gate>);
	}
	if (wrongNetwork.value) {
		return(<Gate title="Switch to the test network"><Muted>This pet lives on the test network. Switch your wallet to the test network and connect again.</Muted></Gate>);
	}
	const view = pet.value;
	if (view === undefined) {
		return(<div class="flex justify-center py-24"><Spinner className="size-8 text-brand" /></div>);
	}
	if (view === null || view.mood === 'ran_away') {
		return(<Adopt {...(view ? { ranAway: view } : {})} />);
	}
	return(<PetHome view={view} />);
}

type Ranking = 'level' | Skill | 'skills' | 'age';

const RANKINGS: { id: Ranking; label: string }[] = [
	{ id: 'level', label: 'Level' },
	{ id: 'strength', label: 'Strength' },
	{ id: 'agility', label: 'Agility' },
	{ id: 'smarts', label: 'Smarts' },
	{ id: 'skills', label: 'All skills' },
	{ id: 'age', label: 'Age' }
];

function skillTotal(view: PetView): number {
	return(view.skills.strength + view.skills.agility + view.skills.smarts);
}

// Highest first; ties go to the higher level, then the more experienced and the older pet.
function score(view: PetView, ranking: Ranking): number[] {
	const overall = [view.level, view.xp, skillTotal(view), view.age_seconds];
	switch (ranking) {
		case 'level':
			return(overall);
		case 'skills':
			return([skillTotal(view), ...overall]);
		case 'age':
			return([view.age_seconds, ...overall]);
		case 'strength':
		case 'agility':
		case 'smarts':
			return([view.skills[ranking], ...overall]);
	}
}

function compareScores(left: number[], right: number[]): number {
	for (let index = 0; index < left.length; index++) {
		const difference = (right[index] ?? 0) - (left[index] ?? 0);
		if (difference !== 0) {
			return(difference);
		}
	}
	return(0);
}

const PLACES = ['bg-gold text-white', 'bg-silver text-white', 'bg-bronze text-white'];
const SHOWN = 25;

function Scoreboard() {
	const [ranking, setRanking] = useState<Ranking>('level');
	const living = pets.value.filter(entry => entry.mood !== 'ran_away');
	const ranAway = pets.value.length - living.length;
	const ranked = living
		.map(entry => ({ entry, score: score(entry, ranking) }))
		.sort((left, right) => compareScores(left.score, right.score) || left.entry.name.localeCompare(right.entry.name))
		.map(({ entry }) => entry);
	const mine = account.value;
	const myPlace = ranked.findIndex(entry => entry.owner === mine);
	return(<Card className="flex flex-col gap-4">
		<div class="flex flex-wrap items-center justify-between gap-3">
			<div class="flex flex-col gap-0.5">
				<Overline>Scoreboard</Overline>
				<span class="text-xs text-text-tertiary">
					{living.length === 1 ? '1 pet' : `${living.length} pets`} on this contract{ranAway > 0 ? `, ${ranAway} ran away` : ''}{myPlace >= 0 ? `; yours is number ${myPlace + 1}` : ''}
				</span>
			</div>
			<div class="flex flex-wrap gap-1 rounded-lg bg-surface-app p-1" role="tablist" aria-label="Rank by">
				{RANKINGS.map(option => <button
					key={option.id}
					type="button"
					role="tab"
					aria-selected={ranking === option.id}
					class={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${ranking === option.id ? 'bg-surface-card text-text-primary shadow-card' : 'text-text-secondary hover:text-text-primary'}`}
					onClick={() => setRanking(option.id)}
				>
					{option.label}
				</button>)}
			</div>
		</div>
		{ranked.length === 0
			? <Muted>No pets yet. Adopt the first, and it tops the board.</Muted>
			: <div class="overflow-x-auto">
				<table class="w-full min-w-[34rem] text-sm">
					<thead>
						<tr class="text-left text-xs uppercase tracking-wider text-text-tertiary">
							<th class="w-10 pb-2 font-semibold">#</th>
							<th class="pb-2 font-semibold">Pet</th>
							<th class="pb-2 text-right font-semibold">Level</th>
							{SKILLS.map(skill => <th key={skill} class="pb-2 text-right font-semibold">{SKILL_TEXT[skill].name}</th>)}
							<th class="pb-2 text-right font-semibold">Age</th>
						</tr>
					</thead>
					<tbody>
						{ranked.slice(0, SHOWN).map((entry, place) => {
							const isMine = entry.owner === mine;
							return(<tr key={entry.owner} class={`border-t border-border-subtle ${isMine ? 'bg-status-bg-focus' : ''}`}>
								<td class="py-2">
									<span class={`flex size-6 items-center justify-center rounded-full text-xs font-bold ${PLACES[place] ?? 'text-text-secondary'}`}>{place + 1}</span>
								</td>
								<td class="py-2">
									<div class="flex items-center gap-2">
										<Pet mood={entry.mood} className="size-9 shrink-0" label={`${entry.name} looks ${entry.mood}`} />
										<div class="flex min-w-0 flex-col">
											<span class="truncate font-medium">{entry.name}{isMine && <span class="ml-1.5"><Tag tone="brand">yours</Tag></span>}</span>
											<ExplorerLink address={entry.owner} />
										</div>
									</div>
								</td>
								<td class="py-2 text-right">
									<span class={`font-semibold ${ranking === 'level' ? 'text-text-focus' : ''}`}>{entry.level}</span>
									<span class="block text-xs text-text-tertiary">{entry.xp.toLocaleString()} XP</span>
								</td>
								{SKILLS.map(skill => <td key={skill} class={`py-2 text-right tabular-nums ${ranking === skill || ranking === 'skills' ? 'font-semibold text-text-focus' : ''}`}>{entry.skills[skill]}</td>)}
								<td class={`py-2 text-right ${ranking === 'age' ? 'font-semibold text-text-focus' : 'text-text-secondary'}`}>{age(entry.age_seconds)}</td>
							</tr>);
						})}
					</tbody>
				</table>
				{ranked.length > SHOWN && <Muted small>And {ranked.length - SHOWN} more.</Muted>}
			</div>}
	</Card>);
}

function Contract() {
	const details = info.value;
	if (!details) {
		return(null);
	}
	return(<Card className="flex flex-col gap-3">
		<Overline>Contract</Overline>
		<dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm">
			<dt class="text-text-secondary">Pet contract</dt>
			<dd class="text-right"><ExplorerLink address={details.contract} kind="storage" /></dd>
			<dt class="text-text-secondary">Shop contract</dt>
			<dd class="text-right"><ExplorerLink address={details.shop} kind="storage" /></dd>
			<dt class="text-text-secondary">WUSD</dt>
			<dd class="text-right"><ExplorerLink address={details.wusd.token} kind="token" /></dd>
			<dt class="text-text-secondary">Sequencer</dt>
			<dd class="text-right"><ExplorerLink address={details.sequencer} /></dd>
			<dt class="text-text-secondary">Meal</dt>
			<dd class="text-right">{wusdAmount(details.mealPrice)} WUSD</dd>
			<dt class="text-text-secondary">Meals in the shop</dt>
			<dd class="text-right">{BigInt(details.stock).toLocaleString()} ({BigInt(details.sold).toLocaleString()} sold)</dd>
			<dt class="text-text-secondary">Sequencer fee per action</dt>
			<dd class="text-right" title={details.fee ? `${formatAtomic(details.fee.perCall)} KTA per call, plus ${formatAtomic(details.fee.perGas)} KTA per unit of gas limit, paid even when the contract refuses the call` : undefined}>
				{details.fee ? `about ${formatAtomic((BigInt(details.fee.perCall) + BigInt(details.fee.perGas) * 20_000n).toString())} KTA` : 'none'}
			</dd>
		</dl>
	</Card>);
}

function Receipts() {
	if (receipts.value.length === 0) {
		return(null);
	}
	return(<Card className="flex flex-col gap-3">
		<Overline>Your calls</Overline>
		<ul class="flex flex-col gap-3">
			{receipts.value.map(receipt => <li key={receipt.at} class="flex flex-col gap-1 border-b border-border-subtle pb-3 last:border-0 last:pb-0">
				<div class="flex justify-between text-sm">
					<span class="font-medium">{ACTION_TEXT[receipt.action]}{receipt.skill ? ` ${SKILL_TEXT[receipt.skill].name.toLowerCase()}` : ''}</span>
					<span class="text-xs text-text-tertiary">{new Date(receipt.at).toLocaleTimeString()}</span>
				</div>
				<Muted small>
					Fee {formatAtomic(receipt.result.fee)} KTA, gas {Number(receipt.result.gasUsed).toLocaleString()}, staple of {receipt.result.blocks.length} blocks{receipt.result.version && `, pet version ${receipt.result.version}`}
				</Muted>
				{receipt.result.blocks[0] && <span class="break-all font-mono text-xs text-text-tertiary">block {receipt.result.blocks[0].slice(0, 16)}...</span>}
			</li>)}
		</ul>
	</Card>);
}

export function App() {
	useEffect(() => {
		let stop: (() => void) | undefined;
		let disposed = false;
		void start().then(cleanup => {
			if (disposed) {
				cleanup();
			} else {
				stop = cleanup;
			}
		});
		return(() => {
			disposed = true;
			stop?.();
		});
	}, []);

	return(<div class="min-h-full">
		<Header />
		<main class="mx-auto grid max-w-6xl gap-6 px-4 py-8 lg:grid-cols-[1fr_320px]">
			<section class="flex min-w-0 flex-col gap-6">
				{notice.value && <div role="alert" class={`rounded-lg px-4 py-3 text-sm ${notice.value.tone === 'error' ? 'bg-status-bg-error text-text-error' : 'bg-status-bg-focus text-text-focus'}`}>
					{notice.value.text}
				</div>}
				<Card className="p-8"><Main /></Card>
				<Scoreboard />
			</section>
			<aside class="flex flex-col gap-4">
				<Contract />
				<Receipts />
			</aside>
		</main>
	</div>);
}
