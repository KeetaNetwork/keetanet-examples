// The dapp's side of the pet server and its contract sequencer (anchor, feat/contract-sequencer-sbpf). A
// call is one wallet approval: keeta_signBlocks for a block from the player's own account, carrying the meal's price
// in WUSD (to feed: the pet contract buys the meal from the shop contract with it), the sequencer's fee in KTA for
// ordering the call (so that no action is free), and then the call itself. The
// wallet shows it all in full: the tokens it sends the contract and the sequencer, and the contract, the state it
// touches and the call's data. The signed block is the call's only authorization. The
// sequencer only orders it among other calls; the network's representatives run it and vote on what it did.

export type Mood = 'happy' | 'content' | 'hungry' | 'bored' | 'starving' | 'ran_away';

/** The skills a pet trains, in the order of the contract's `Skill` enum. */
export const SKILLS = ['strength', 'agility', 'smarts'] as const;
export type Skill = typeof SKILLS[number];

export interface PetView {
	owner: string
	name: string
	born: number
	age_seconds: number
	fullness: number
	happiness: number
	mood: Mood
	meals: number
	plays: number
	xp: number
	level: number
	/** The experience the pet's level started at, and the next level's (the same at the top level) */
	level_xp: number
	next_level_xp: number
	skills: { [S in Skill]: number }
	/** How far each skill can grow at this level */
	skill_cap: number
	trainings: number
	/** When the pet may train next, in seconds: rested, with the allowance for a session */
	train_ready_at: number
	/** The experience the pet may still earn, and when its allowance is full (in the past when it is) */
	xp_allowance: number
	xp_allowance_full_at: number
}

/** WUSD: the test stablecoin meals are paid in. */
export interface TokenInfo {
	token: string
	symbol: string
	decimalPlaces: number
	issuer: string
}

export interface PetInfo {
	network: 'test'
	sequencer: string
	operator: string
	/** The pet contract */
	contract: string
	/** The shop contract the pet buys its meals from */
	shop: string
	baseToken: string
	wusd: TokenInfo
	/** A meal's price, in atomic WUSD; the meals the shop has left, and has sold */
	mealPrice: string
	stock: string
	sold: string
	/** The contract sequencer (a service of its own) */
	sequencerURL: string
	/** What the sequencer charges for each call, in atomic units of `token`: per call, and per unit of gas limit */
	fee: { token: string; perCall: string; perGas: string } | null
	/** Representatives on the test network's ID the server uses instead of its own (KEETA_TEST_REPS); none on the test network */
	representatives: { key: string; api: string; p2p: string }[]
}

export type PetAction = { adopt: { name: string }} | { feed: { [key: string]: never }} | { play: { [key: string]: never }} | { train: { skill: Skill }};

/** What a call runs: a contract, every account it touches, and borsh data (base64). */
export interface Instruction {
	contract: string
	accounts: { owner: string; id: string; writable: boolean }[]
	data: string
}

export interface PreparedCall {
	instruction: Instruction
	unsignedBlock: string
	digest: string
	funds: { token: string; amount: string }[]
	/** Gas the call used in its dry run, and the limit the block gives it */
	gasUsed: string
	gasLimit: string
	/** The sequencer's fee, which the block pays it */
	fee: string
}

/** What the call did, as the representatives' votes recorded it. */
export interface CallResult {
	/** The published staple's blocks: the player's, then the sequencer's ordering on the contract's chain */
	blocks: string[]
	gasUsed: string
	/** The pet's new version: one more for every call that changed it */
	version: string
	/** The sequencer's fee the call paid */
	fee: string
}

// What the dapp needs from the wallet; KeetaWalletClient provides it.
export interface PetWallet {
	signBlocks(blocks: { unsignedBlock: string; digest?: string }[]): Promise<{ signatures: string[] }>
}

export type CallStep = 'preparing' | 'signing-block' | 'publishing';

export class SequencerError extends Error {
	override readonly name = 'SequencerError';
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
	return(typeof value === 'object' && value !== null);
}

function isPetView(value: unknown): value is PetView {
	return(isRecord(value) && typeof value['owner'] === 'string' && typeof value['fullness'] === 'number' && typeof value['mood'] === 'string' && typeof value['level'] === 'number' && isRecord(value['skills']));
}

function hasStrings<T>(value: unknown, names: string[]): value is T {
	return(isRecord(value) && names.every(name => typeof value[name] === 'string'));
}

function base64ToBytes(text: string): Uint8Array {
	const binary = atob(text);
	const bytes = new Uint8Array(binary.length);
	for (let index = 0; index < binary.length; index++) {
		bytes[index] = binary.charCodeAt(index);
	}
	return(bytes);
}

// The pet contract's instruction data for an action begins with its tag (the borsh enum: Init, Adopt, Feed, Play,
// SetShop, Pets, Train); training names the skill next.
function actionPrefix(action: PetAction): number[] {
	if ('train' in action) {
		return([6, SKILLS.indexOf(action.train.skill)]);
	}
	return(['adopt' in action ? 1 : 'feed' in action ? 2 : 3]);
}

// Check the server built the call asked for: this contract, this action, writing only the caller's own pet (and, to
// feed, the shop's account, which the pet passes on to the shop). The wallet shows the block in full too, so the player
// sees what is signed whatever the server sent.
function checkInstruction(instruction: unknown, contracts: { contract: string; shop: string }, action: PetAction): instruction is Instruction {
	if (!isRecord(instruction) || instruction['contract'] !== contracts.contract || typeof instruction['data'] !== 'string' || !Array.isArray(instruction['accounts'])) {
		return(false);
	}
	const data = base64ToBytes(instruction['data']);
	const accounts: unknown[] = instruction['accounts'];
	const owners = accounts.map(account => isRecord(account) ? account['owner'] : undefined);
	const writable = accounts.map(account => isRecord(account) && account['writable'] === true);
	const pet = owners[0] === contracts.contract && owners[1] === contracts.contract && !(writable[0] ?? true) && (writable[1] ?? false);
	const shop = 'feed' in action ? accounts.length === 3 && owners[2] === contracts.shop && (writable[2] ?? false) : accounts.length === 2;
	const prefix = actionPrefix(action);
	const exact = 'adopt' in action || data.length === prefix.length;
	return(prefix.every((byte, index) => data[index] === byte) && exact && pet && shop);
}

export class PetSequencer {
	readonly #base: string;
	readonly #sequencer: string;

	// `base` is the pet server, `sequencer` the contract sequencer; in the browser both are this site (Vite proxies them).
	constructor(base = '', sequencer = base) {
		this.#base = base;
		this.#sequencer = sequencer;
	}

	async #request(path: string, body?: unknown, base = this.#base): Promise<unknown> {
		const response = await fetch(`${base}${path}`, body === undefined ? {} : {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		});
		const data: unknown = await response.json().catch(() => null);
		if (!response.ok || (isRecord(data) && data['ok'] === false)) {
			const message = isRecord(data) ? data['message'] ?? data['error'] : undefined;
			throw(new SequencerError(typeof message === 'string' ? message : `The sequencer answered ${response.status}`));
		}
		return(data);
	}

	async info(): Promise<PetInfo> {
		const info = await this.#request('/pet/info');
		if (!hasStrings<PetInfo>(info, ['contract', 'shop', 'sequencer', 'baseToken', 'mealPrice']) || !isRecord(info.wusd) || typeof info.wusd.token !== 'string') {
			throw(new SequencerError('The sequencer sent unexpected info'));
		}
		return(info);
	}

	// Every pet as of now (the contract's Pets view, run read-only by a representative), and `owner`'s if given.
	async pets(owner?: string): Promise<{ pets: PetView[]; mine: PetView | null }> {
		const answer = await this.#request('/pet/pets', owner === undefined ? {} : { owner });
		const pets = isRecord(answer) && Array.isArray(answer['pets']) ? answer['pets'].filter(isPetView) : [];
		const mine = isRecord(answer) && isPetView(answer['mine']) ? answer['mine'] : null;
		return({ pets, mine });
	}

	// KTA for `account`'s fees from the pet server's operator; what it holds afterwards.
	async faucet(account: string): Promise<bigint> {
		const answer = await this.#request('/pet/faucet', { account });
		const balance = isRecord(answer) ? answer['balance'] : undefined;
		return(BigInt(typeof balance === 'string' ? balance : '0'));
	}

	// WUSD for `account`'s meals, from its issuer; what it holds afterwards.
	async wusd(account: string): Promise<bigint> {
		const answer = await this.#request('/pet/wusd', { account });
		const balance = isRecord(answer) ? answer['balance'] : undefined;
		return(BigInt(typeof balance === 'string' ? balance : '0'));
	}

	// What `account` holds of WUSD and KTA.
	async wallet(account: string): Promise<{ wusd: bigint; kta: bigint }> {
		const answer = await this.#request('/pet/wallet', { account });
		const amount = (name: string): bigint => {
			const value = isRecord(answer) ? answer[name] : undefined;
			return(BigInt(typeof value === 'string' ? value : '0'));
		};
		return({ wusd: amount('wusd'), kta: amount('kta') });
	}

	// Runs one pet action through the wallet. Each step follows the previous one; nothing is retried.
	async call(contracts: { contract: string; shop: string }, account: string, action: PetAction, wallet: PetWallet, onStep?: (step: CallStep, prepared?: PreparedCall) => void): Promise<CallResult> {
		onStep?.('preparing');
		const prepared = await this.#request('/pet/prepare', { account, action });
		if (!hasStrings<PreparedCall>(prepared, ['unsignedBlock', 'digest', 'gasUsed', 'gasLimit', 'fee'])) {
			throw(new SequencerError('The sequencer sent an unexpected block'));
		}
		if (!checkInstruction(prepared.instruction, contracts, action)) {
			throw(new SequencerError('The sequencer prepared a different call from the one asked for'));
		}

		onStep?.('signing-block', prepared);
		const { signatures } = await wallet.signBlocks([{ unsignedBlock: prepared.unsignedBlock, digest: prepared.digest }]);
		const [signature] = signatures;
		if (signature === undefined || signatures.length !== 1) {
			throw(new SequencerError('The wallet returned no signature'));
		}
		const sealed = await this.#request('/pet/seal', { digest: prepared.digest, signature });
		const block = isRecord(sealed) ? sealed['block'] : undefined;
		if (typeof block !== 'string') {
			throw(new SequencerError('The sequencer did not seal the block'));
		}

		onStep?.('publishing', prepared);
		const result = await this.#request('/api/submit', { blocks: [block] }, this.#sequencer);
		const blocks = isRecord(result) && Array.isArray(result['blocks']) ? result['blocks'].filter(hash => typeof hash === 'string') : [];
		const calls: unknown[] = isRecord(result) && Array.isArray(result['calls']) ? result['calls'] : [];
		const outcome = calls.find(call => isRecord(call) && typeof call['block'] === 'string' && call['block'].toUpperCase() === prepared.digest);
		if (!isRecord(outcome) || typeof outcome['gasUsed'] !== 'string' || !Array.isArray(outcome['writes'])) {
			throw(new SequencerError("The sequencer did not report the call's outcome"));
		}
		const writes: unknown[] = outcome['writes'];
		const failure = outcome['failure'];
		if (isRecord(failure)) {
			throw(new SequencerError(`The pet contract refused that: ${String(failure['message'])}. Your block still landed and paid the sequencer's fee, but changed nothing.`));
		}
		const [write] = writes;
		return({ blocks, gasUsed: outcome['gasUsed'], version: isRecord(write) && typeof write['version'] === 'string' ? write['version'] : '', fee: prepared.fee });
	}
}
