import { createHash } from 'node:crypto';
import type { Account, Instruction, KeetaNet } from './anchor';

// The wire formats of the keeta-pet contract and the shop it buys its food from (contracts/keeta-pet and
// contracts/keeta-pet-shop): borsh instructions and views, and the ids of their accounts.

/** The skills a pet trains, in the order of the contract's `Skill` enum. */
export const SKILLS = ['strength', 'agility', 'smarts'] as const;
export type Skill = typeof SKILLS[number];

export type PetAction = { adopt: { name: string }} | { feed: { [key: string]: never }} | { play: { [key: string]: never }} | { train: { skill: Skill }};

const MOODS = ['happy', 'content', 'hungry', 'bored', 'starving', 'ran_away'] as const;
export type Mood = typeof MOODS[number];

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

/** An account as contracts see it: the key type byte and public key, zero-padded to 34 bytes. */
export function contractAddress(account: Account): Buffer {
	const raw = Buffer.from(account.publicKeyAndType);
	return(Buffer.concat([raw, Buffer.alloc(34 - raw.length)]));
}

function stateId(...seeds: Buffer[]): string {
	return(createHash('sha256').update(Buffer.concat(seeds)).digest('hex'));
}

export const CONFIG_ID = stateId(Buffer.from('config'));
/** The shop contract's one account. */
export const SHOP_ID = stateId(Buffer.from('shop'));

export function petId(owner: Account): string {
	return(stateId(Buffer.from('pet'), contractAddress(owner)));
}

function u128(value: bigint): Buffer {
	const bytes = Buffer.alloc(16);
	bytes.writeBigUInt64LE(value & 0xffff_ffff_ffff_ffffn, 0);
	bytes.writeBigUInt64LE(value >> 64n, 8);
	return(bytes);
}

function u64(value: bigint): Buffer {
	const bytes = Buffer.alloc(8);
	bytes.writeBigUInt64LE(value);
	return(bytes);
}

function string(text: string): Buffer {
	const bytes = Buffer.from(text, 'utf8');
	const length = Buffer.alloc(4);
	length.writeUInt32LE(bytes.length);
	return(Buffer.concat([length, bytes]));
}

function instruction(contract: string, accounts: Instruction['accounts'], data: Buffer): Instruction {
	return({ contract, accounts, data: data.toString('base64') });
}

/** Name the shop the pet buys food from; the caller becomes the admin. */
export function initInstruction(contract: string, shop: Account): Instruction {
	const data = Buffer.concat([Buffer.from([0]), contractAddress(shop)]);
	return(instruction(contract, [{ owner: contract, id: CONFIG_ID, writable: true }], data));
}

function actionData(action: PetAction): Buffer {
	if ('adopt' in action) {
		return(Buffer.concat([Buffer.from([1]), string(action.adopt.name)]));
	}
	if ('train' in action) {
		return(Buffer.from([6, SKILLS.indexOf(action.train.skill)]));
	}
	return(Buffer.from(['feed' in action ? 2 : 3]));
}

/**
 * A pet action by `owner`: the config, then the owner's pet account. Feeding lists the shop's account third: the pet
 * passes it on when it calls the shop to buy the meal.
 */
export function actionInstruction(contract: string, owner: Account, action: PetAction, shop: string): Instruction {
	const data = actionData(action);
	return(instruction(contract, [
		{ owner: contract, id: CONFIG_ID, writable: false },
		{ owner: contract, id: petId(owner), writable: true },
		...('feed' in action ? [{ owner: shop, id: SHOP_ID, writable: true }] : [])
	], data));
}

/** The shop's state. */
export interface ShopState {
	admin: string
	token: string
	price: bigint
	stock: bigint
	sold: bigint
	accounted: bigint
}

/** Open the shop: meals at `price` of `token`, `stock` of them; the caller becomes its admin. */
export function openShopInstruction(shop: string, token: Account, price: bigint, stock: bigint): Instruction {
	return(instruction(shop, [{ owner: shop, id: SHOP_ID, writable: true }], Buffer.concat([Buffer.from([0]), contractAddress(token), u128(price), u64(stock)])));
}

/** Admin only: add `quantity` meals to the stock. */
export function restockInstruction(shop: string, quantity: bigint): Instruction {
	return(instruction(shop, [{ owner: shop, id: SHOP_ID, writable: true }], Buffer.concat([Buffer.from([2]), u64(quantity)])));
}

/** The shop's `Info` view. */
export function shopInfoInstruction(shop: string): Instruction {
	return(instruction(shop, [{ owner: shop, id: SHOP_ID, writable: false }], Buffer.from([5])));
}

/** Decode the shop's `Info` view (or its account's data): a borsh `Shop`. */
export function decodeShop(KeetaNet: KeetaNet, data: Buffer): ShopState {
	const address = (at: number): string => {
		const bytes = data.subarray(at, at + 34);
		const type = bytes[0] ?? 0xff;
		return(KeetaNet.lib.Account.fromPublicKeyAndType(Buffer.from(bytes.subarray(0, type === 0 || type === 6 ? 34 : 33))).publicKeyString.get());
	};
	const u128At = (at: number): bigint => data.readBigUInt64LE(at) | (data.readBigUInt64LE(at + 8) << 64n);
	if (data.length < 34 + 34 + 16 + 8 + 8 + 16) {
		throw(new Error('The shop returned a short view'));
	}
	return({ admin: address(0), token: address(34), price: u128At(68), stock: data.readBigUInt64LE(84), sold: data.readBigUInt64LE(92), accounted: u128At(100) });
}

/** The `Pets` view over the given pet accounts. */
export function petsInstruction(contract: string, petIds: string[]): Instruction {
	return(instruction(contract, [
		{ owner: contract, id: CONFIG_ID, writable: false },
		...petIds.map(id => ({ owner: contract, id, writable: false }))
	], Buffer.from([5])));
}

/** Decode the `Pets` view: a borsh `Vec<PetView>`, owners turned back into addresses. */
export function decodePets(KeetaNet: KeetaNet, data: Buffer): PetView[] {
	let at = 0;
	const take = (length: number): Buffer => {
		if (at + length > data.length) {
			throw(new Error('The pet contract returned a short view'));
		}
		const slice = data.subarray(at, at + length);
		at += length;
		return(slice);
	};
	const u64 = (): number => Number(take(8).readBigUInt64LE());
	const u32 = (): number => take(4).readUInt32LE();
	const u16 = (): number => take(2).readUInt16LE();
	const text = (): string => take(take(4).readUInt32LE()).toString('utf8');
	const owner = (): string => {
		const bytes = take(34);
		const type = bytes[0] ?? 0xff;
		const raw = bytes.subarray(0, type === 0 || type === 6 ? 34 : 33);
		return(KeetaNet.lib.Account.fromPublicKeyAndType(Buffer.from(raw)).publicKeyString.get());
	};

	const count = take(4).readUInt32LE();
	const views: PetView[] = [];
	for (let index = 0; index < count; index++) {
		const view = { owner: owner(), name: text(), born: u64(), age_seconds: u64(), fullness: u64(), happiness: u64() };
		const mood = MOODS[take(1)[0] ?? 0xff];
		if (mood === undefined) {
			throw(new Error('The pet contract returned an unknown mood'));
		}
		const counts = { meals: u64(), plays: u64(), xp: u64(), level: u32(), level_xp: u64(), next_level_xp: u64() };
		const skills = { strength: u16(), agility: u16(), smarts: u16() };
		views.push({ ...view, mood, ...counts, skills, skill_cap: u16(), trainings: u64(), train_ready_at: u64(), xp_allowance: u64(), xp_allowance_full_at: u64() });
	}
	return(views);
}
