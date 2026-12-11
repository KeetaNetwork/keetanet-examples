import type * as KeetaNetModule from '@keetanetwork/keetanet-client';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The contracts client comes from @keetanetwork/anchor. Everything, KeetaNet included, is loaded from that package so
// there is one copy of keetanet-client and one class identity for accounts and blocks.

export type KeetaNet = typeof KeetaNetModule;
export type Account = InstanceType<KeetaNet['lib']['Account']>;
export type KeyPairAccount = ReturnType<Account['assertAccount']>;
export type UserClient = InstanceType<KeetaNet['UserClient']>;
export type Block = InstanceType<KeetaNet['lib']['Block']>;

/** What a call runs: a contract, every account it touches, and borsh data (base64). */
export interface Instruction {
	contract: string
	accounts: { owner: string; id: string; writable: boolean }[]
	data: string
}

export interface ContractsProvider {
	readonly sequencer: string
	/** The sequencer's fee for one call with this gas limit; `undefined` if it charges nothing */
	feeFor(gasLimit?: bigint): { sequencer: string; token: string; amount: bigint } | undefined
	call(input: { instruction: Instruction; funds?: { token: string; amount: bigint }[]; gasLimit?: bigint }): Promise<{ blocks: string[]; gasUsed: bigint }>
}

export interface ContractsClient {
	deploy(input: { code: Uint8Array; sequencer: string; admin?: string }): Promise<{ contract: string; block: string }>
	getContract(contract: string): Promise<{ codeHash: string; admin: string | null; creator: string; sequencer: string } | null>
	listState(contract: string, options?: { startAfter?: string; limit?: number }): Promise<{ id: string; version: bigint; data: Buffer }[]>
	simulate(input: { instruction: Instruction; funds?: { token: string; amount: bigint }[]; caller?: string }): Promise<{ gasUsed: bigint; returnData: Buffer; writes: { owner: string; id: string; version: bigint }[] }>
}

export interface Anchor {
	KeetaNet: KeetaNet
	Client: new(client: UserClient, config: { account: KeyPairAccount; root: Account }) => ContractsClient
	Provider: new(id: string, info: { sequencer: string; fee?: { token: string; perCall: string; perGas: string }; operations: { submit: string }}, parent: ContractsClient) => ContractsProvider
	UserError: new(message: string) => Error
}

function isRecord(value: unknown): value is { [key: string]: unknown } {
	return(typeof value === 'object' && value !== null);
}

function has<T>(value: unknown, names: string[]): value is T {
	return(isRecord(value) && names.every(name => name in value));
}

async function load(root: string, path: string): Promise<{ [key: string]: unknown }> {
	const loaded: unknown = await import(pathToFileURL(join(root, path)).href);
	if (!isRecord(loaded)) {
		throw(new Error(`${path} did not load`));
	}
	return(loaded);
}

export async function loadAnchor(): Promise<Anchor> {
	const root = dirname(createRequire(import.meta.url).resolve('@keetanetwork/anchor/package.json'));
	if (!existsSync(join(root, 'services/contracts/client.js'))) {
		throw(new Error(`The @keetanetwork/anchor in ${root} has no contracts client: install a release with contracts (npm install)`));
	}
	// The package's client index first: the contracts client is reached through it, so its modules load without a cycle.
	const client = await load(root, 'client/index.js');
	const [contracts, errors] = await Promise.all([
		load(root, 'services/contracts/client.js'),
		load(root, 'lib/error.js')
	]);
	const anchor = {
		KeetaNet: client['KeetaNet'],
		Client: contracts['KeetaContractsAnchorClient'],
		Provider: contracts['KeetaContractsAnchorProvider'],
		UserError: errors['KeetaAnchorUserError']
	};
	if (!has<Anchor>(anchor, Object.keys(anchor)) || Object.values(anchor).some(value => value === undefined)) {
		throw(new Error(`The @keetanetwork/anchor in ${root} is missing an export of its contracts client`));
	}
	if (!('CONTRACT_CALL' in anchor.KeetaNet.lib.Block.OperationType)) {
		throw(new Error(`The @keetanetwork/anchor in ${root} loads a keetanet-client without contracts: install a release with contracts (npm install)`));
	}
	return(anchor);
}
