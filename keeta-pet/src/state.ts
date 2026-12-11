import { computed, effect, signal } from '@preact/signals';
import { KeetaProviderError, KeetaWalletClient, type KeetaProviderState, type KeetaTokenBalance } from '@keetanetwork/wallet-sdk';
import { type CallResult, type CallStep, type PetAction, type PetInfo, type PetView, type PreparedCall, type Skill, PetSequencer, SKILLS } from './protocol';

export type Detection = 'detecting' | 'ready' | 'unavailable';
export type ActionName = 'adopt' | 'feed' | 'play' | 'train';

export interface Busy {
	action: ActionName
	skill?: Skill
	step: CallStep
	prepared?: PreparedCall
}

export interface Receipt {
	action: ActionName
	skill?: Skill
	at: number
	result: CallResult
}

const POLL_MS = 4_000;
const sequencer = new PetSequencer();

export const detection = signal<Detection>('detecting');
export const wallet = signal<KeetaWalletClient | undefined>(undefined);
export const providerState = signal<KeetaProviderState | undefined>(undefined);
export const info = signal<PetInfo | undefined>(undefined);
export const infoError = signal<string | undefined>(undefined);
export const pet = signal<PetView | null | undefined>(undefined);
export const pets = signal<PetView[]>([]);
export const balance = signal<KeetaTokenBalance | undefined>(undefined);
// WUSD, which meals are paid in: what the player holds, and whether its issuer has granted them ACCESS to hold it.
export const wusdBalance = signal<bigint | undefined>(undefined);
export const wusdAccess = signal<boolean | undefined>(undefined);
export const busy = signal<Busy | undefined>(undefined);
export const receipts = signal<Receipt[]>([]);
export const notice = signal<{ tone: 'error' | 'info'; text: string } | undefined>(undefined);
// Bumped after a successful action so the pet can animate it; "level-up" when the action raised its level.
export const lastAction = signal<{ action: ActionName | 'level-up'; at: number } | undefined>(undefined);
// The time, in seconds, ticking so the training rest counts down.
export const now = signal(Math.floor(Date.now() / 1000));

export const account = computed(() => {
	const state = providerState.value;
	return(state?.connected ? state.accounts[0] : undefined);
});
export const locked = computed(() => {
	const state = providerState.value;
	return(state?.connected ? state.locked : false);
});
export const wrongNetwork = computed(() => {
	const state = providerState.value;
	return(state !== undefined && info.value !== undefined && state.network !== info.value.network);
});

export function describeError(error: unknown): string {
	switch (KeetaProviderError.is(error) ? error.code : undefined) {
		case 4001:
			return('You declined in the wallet.');
		case 4100:
			return('The wallet is locked, or this site is no longer connected to the active account. Unlock it and connect again.');
		case 4200:
			return('This wallet cannot sign blocks for sites (keeta_signBlocks). Load the development extension that "make up" builds.');
		case 4900:
			return('The wallet is unavailable. Open it, or reload this page after reloading the extension.');
		default:
			return(error instanceof Error ? error.message : String(error));
	}
}

async function refreshProviderState(): Promise<void> {
	const client = wallet.value;
	if (client) {
		providerState.value = await client.getProviderState();
	}
}

async function refreshBalance(): Promise<void> {
	const client = wallet.value;
	const base = info.value?.baseToken;
	const owner = account.value;
	if (!client || !owner || locked.value || wrongNetwork.value) {
		balance.value = undefined;
		wusdBalance.value = undefined;
		wusdAccess.value = undefined;
		return;
	}
	try {
		balance.value = (await client.getBalances()).find(entry => entry.isKTA || entry.tokenPublicKey === base);
	} catch {
		balance.value = undefined;
	}
	try {
		const held = await sequencer.wallet(owner);
		wusdBalance.value = held.wusd;
		wusdAccess.value = held.access;
	} catch {
		wusdBalance.value = undefined;
		wusdAccess.value = undefined;
	}
}

// The shop's stock changes as pets eat.
async function refreshInfo(): Promise<void> {
	try {
		info.value = await sequencer.info();
	} catch {
		/* Kept as it was */
	}
}

export async function refreshPets(): Promise<void> {
	const contract = info.value?.contract;
	if (!contract) {
		return;
	}
	const owner = account.value;
	const { mine, pets: all } = await sequencer.pets(owner);
	pet.value = owner ? mine : undefined;
	pets.value = all;
}

function refreshAfterChange(..._ignoreChanged: unknown[]): void {
	void refreshPets().catch(() => undefined);
	void refreshBalance();
}

export async function start(): Promise<() => void> {
	const stops: (() => void)[] = [];
	const loadInfo = async () => {
		try {
			info.value = await sequencer.info();
			infoError.value = undefined;
		} catch (error) {
			infoError.value = `The pet server is not reachable (${describeError(error)}). Start everything with "make up" in keetanet-examples/keeta-pet.`;
		}
	};
	await loadInfo();

	try {
		const client = await KeetaWalletClient.detect({ timeoutMs: 2_000 });
		wallet.value = client;
		detection.value = 'ready';
		stops.push(
			client.on('accountsChanged', () => {
				void refreshProviderState();
			}),
			client.on('networkChanged', () => {
				void refreshProviderState();
			}),
			client.on('lockChanged', () => {
				void refreshProviderState();
			}),
			client.on('disconnect', () => {
				void refreshProviderState();
			})
		);
		await refreshProviderState();
	} catch {
		detection.value = 'unavailable';
	}

	// Reading the signals as arguments makes the effect run again when the account, the pet server or the lock changes.
	stops.push(effect(() => {
		refreshAfterChange(account.value, info.value, locked.value);
	}));

	const clock = setInterval(() => {
		now.value = Math.floor(Date.now() / 1000);
	}, 1_000);
	stops.push(() => clearInterval(clock));

	const timer = setInterval(() => {
		if (info.value === undefined) {
			void loadInfo();
			return;
		}
		void refreshPets().catch(() => undefined);
	}, POLL_MS);
	stops.push(() => clearInterval(timer));

	return(() => stops.forEach(stop => stop()));
}

export async function connect(): Promise<void> {
	const client = wallet.value;
	if (!client) {
		return;
	}
	notice.value = undefined;
	try {
		await client.connect();
	} catch (error) {
		notice.value = { tone: 'error', text: describeError(error) };
	}
	await refreshProviderState();
}

export async function disconnect(): Promise<void> {
	await wallet.value?.disconnect();
	await refreshProviderState();
}

// KTA from the pet server's operator, for fees.
export const funding = signal(false);
export async function getTokens(): Promise<void> {
	const owner = account.value;
	if (!owner || funding.value) {
		return;
	}
	funding.value = true;
	notice.value = undefined;
	try {
		await sequencer.faucet(owner);
		await refreshBalance();
		notice.value = { tone: 'info', text: 'The pet server sent you KTA.' };
	} catch (error) {
		notice.value = { tone: 'error', text: describeError(error) };
	} finally {
		funding.value = false;
	}
}

// WUSD for meals: its issuer grants the player ACCESS to hold it, then sends some.
export const fundingWUSD = signal(false);
export async function getWUSD(): Promise<void> {
	const owner = account.value;
	if (!owner || fundingWUSD.value) {
		return;
	}
	fundingWUSD.value = true;
	notice.value = undefined;
	try {
		await sequencer.wusd(owner);
		await refreshBalance();
		notice.value = { tone: 'info', text: 'The WUSD issuer granted your account ACCESS to WUSD, and sent you some.' };
	} catch (error) {
		notice.value = { tone: 'error', text: describeError(error) };
	} finally {
		fundingWUSD.value = false;
	}
}

function message(action: ActionName, option: string): PetAction {
	switch (action) {
		case 'adopt':
			return({ adopt: { name: option }});
		case 'feed':
			return({ feed: {}});
		case 'play':
			return({ play: {}});
		case 'train':
			return({ train: { skill: SKILLS.find(skill => skill === option) ?? 'strength' }});
	}
}

// `option` is the name to adopt with, or the skill to train.
export async function act(action: ActionName, option = ''): Promise<void> {
	const client = wallet.value;
	const owner = account.value;
	const contracts = info.value;
	if (!client || !owner || !contracts || busy.value) {
		return;
	}
	const call = message(action, option);
	const skill = 'train' in call ? { skill: call.train.skill } : {};
	const levelBefore = pet.value?.level;
	notice.value = undefined;
	busy.value = { action, ...skill, step: 'preparing' };
	try {
		const result = await sequencer.call(contracts, owner, call, client, (step, prepared) => {
			busy.value = { action, ...skill, step, ...(prepared ? { prepared } : {}) };
		});
		receipts.value = [{ action, ...skill, at: Date.now(), result }, ...receipts.value].slice(0, 8);
		await Promise.all([refreshPets(), refreshBalance(), refreshInfo()]);
		const after = pet.value;
		const leveledUp = action !== 'adopt' && levelBefore !== undefined && after !== null && after !== undefined && after.level > levelBefore;
		lastAction.value = { action: leveledUp ? 'level-up' : action, at: Date.now() };
		if (leveledUp) {
			notice.value = { tone: 'info', text: `${after.name} reached level ${after.level}! Its skills can now grow to ${after.skill_cap}.` };
		}
	} catch (error) {
		notice.value = { tone: 'error', text: describeError(error) };
	} finally {
		busy.value = undefined;
	}
}
