import * as KeetaNet from '@keetanetwork/keetanet-client';
import type { BlockJSONOperations } from '@keetanetwork/keetanet-client/lib/block/operations.js';
import { type PetAction, type PetWallet, PetSequencer } from '../src/protocol';

// Plays the game end to end against a running pet server, with a throwaway key standing in for the wallet: it signs each block the pet server prepares, as keeta_signBlocks does once the player approves. Feeding
// needs WUSD, a permissioned token: the player cannot feed until its issuer grants them ACCESS; then the meal's WUSD
// goes to the pet contract, which pays the shop contract and buys the meal from it. Training raises a skill and earns
// experience, then the pet rests, and every pet's level and skills are on the scoreboard.
// Then checks that the representatives, not only the pet server's dry run, refuse what the contract does not allow,
// and that a signed call cannot be changed or spent twice. If the sequencer charges a fee, every action costs the
// player that fee in KTA; otherwise the sequencer pays the representatives' fees, and the player pays nothing in KTA.

const base = process.env['PET_SERVER_URL'] ?? 'http://localhost:3072';

function log(...parts: unknown[]): void {
	process.stdout.write(`${parts.map(part => typeof part === 'string' ? part : JSON.stringify(part)).join(' ')}\n`);
}

async function post(path: string, body: unknown, to = base): Promise<{ status: number; data: unknown }> {
	const reply = await fetch(`${to}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
	const data: unknown = await reply.json();
	return({ status: reply.status, data });
}

function text(value: unknown, name: string): string {
	const found: unknown = typeof value === 'object' && value !== null ? Reflect.get(value, name) : undefined;
	return(typeof found === 'string' ? found : '');
}

async function refused(what: string, attempt: () => Promise<{ status: number; data: unknown }>, pattern: RegExp): Promise<void> {
	const { status, data } = await attempt();
	const message = text(data, 'message') || text(data, 'error');
	log(`${what}:`, status, message.slice(0, 160));
	if (status < 400 || !pattern.test(message)) {
		throw(new Error(`${what} was not refused as expected`));
	}
}

async function main(): Promise<void> {
	const info = await new PetSequencer(base).info();
	const sequencer = new PetSequencer(base, info.sequencerURL);
	log('contract', info.contract);
	const { Account, Block } = KeetaNet.lib;
	// The test network, unless the pet server runs on other representatives on its ID.
	const reps = info.representatives.length === 0 ? KeetaNet.Client.fromNetwork('test') : new KeetaNet.Client(info.representatives.map(rep => ({ key: Account.fromPublicKeyString(rep.key).assertAccount(), endpoints: { api: rep.api, p2p: rep.p2p }})));

	const player = Account.fromSeed(Account.generateRandomSeed(), 0);
	const address = player.publicKeyString.get();
	log('player', address, 'balance', (await sequencer.faucet(address)).toString());

	const baseToken = KeetaNet.lib.Account.generateBaseAddresses(KeetaNet.Client.Config.NetworkIDs.test).baseToken;
	const wusd = Account.fromPublicKeyString(info.wusd.token).assertKeyType(Account.AccountKeyAlgorithm.TOKEN);
	const balance = async () => await reps.getBalance(player, baseToken);
	const start = await balance();
	let spent = 0n;
	const mealPrice = BigInt(info.mealPrice);

	// A block's signature is the signer's over its hash, as UnsignedBlock.seal makes it, in hex.
	const wallet: PetWallet = {
		signBlocks: async blocks => ({
			signatures: await Promise.all(blocks.map(async block => {
				const digest = Buffer.from(block.digest ?? '', 'hex');
				const signature = await player.sign(new Uint8Array(digest).buffer, { ancillaryData: new Uint8Array(Buffer.from(block.unsignedBlock, 'base64')).buffer });
				return(Buffer.from(signature.getBuffer()).toString('hex').toUpperCase());
			}))
		})
	};
	const play = async (action: PetAction) => {
		const result = await sequencer.call(info, address, action, wallet, step => log('  ', step));
		log(Object.keys(action)[0] ?? '', result);
		spent += BigInt(result.fee);
	};

	await play({ adopt: { name: 'Smoke' }});

	// WUSD is permissioned: until its issuer grants the player ACCESS, the player cannot hold it, so cannot feed.
	await refused('feeding without WUSD access', async () => await post('/pet/prepare', { account: address, action: { feed: {}}}), /may not hold WUSD/iu);
	log('player WUSD', (await sequencer.wusd(address)).toString(), 'access', (await sequencer.wallet(address)).access);
	const shopBefore = await reps.getBalance(info.shop, wusd);

	await play({ feed: {}});
	await play({ play: {}});

	// Training raises one skill by a point (two for a happy pet) and earns 30 experience: with the meal's 10 and the
	// game's 20 that makes 60, level 2. Then the pet rests a minute, and the pet server's dry run says so.
	const { mine: rested } = await sequencer.pets(address);
	const learns = rested?.mood === 'happy' ? 2 : 1;
	await play({ train: { skill: 'smarts' }});
	const { mine: trained } = await sequencer.pets(address);
	log('trained', trained);
	if (trained?.skills.smarts !== learns || trained.xp !== 60 || trained.level !== 2 || trained.trainings !== 1 || trained.skill_cap !== 10) {
		throw(new Error('training did not raise the skill and the level'));
	}
	await refused('training again at once', async () => await post('/pet/prepare', { account: address, action: { train: { skill: 'agility' }}}), /resting/iu);
	await refused('training an unknown skill', async () => await post('/pet/prepare', { account: address, action: { train: { skill: 'flying' }}}), /action must be/iu);
	const after = await new PetSequencer(base).info();
	log('shop', { stock: after.stock, sold: after.sold, holds: (await reps.getBalance(info.shop, wusd)).toString() });
	if (BigInt(after.sold) !== BigInt(info.sold) + 1n || await reps.getBalance(info.shop, wusd) !== shopBefore + mealPrice) {
		throw(new Error('the pet did not buy the meal from the shop'));
	}
	if (await reps.getBalance(player, wusd) !== 25_000_000n - mealPrice) {
		throw(new Error('the meal did not cost the player its price in WUSD'));
	}

	// The pet server's dry run refuses a second adoption before the wallet sees it...
	await refused('second adoption, prepared', async () => await post('/pet/prepare', { account: address, action: { adopt: { name: 'Again' }}}), /already|adopt|exists/iu);

	// ...but a block that skips the dry run and goes straight to the sequencer lands as a failed call: it changes
	// nothing, and still pays the sequencer's fee if it charges one.
	const prepared = await post('/pet/prepare', { account: address, action: { play: {}}});
	const instruction: unknown = typeof prepared.data === 'object' && prepared.data !== null ? Reflect.get(prepared.data, 'instruction') : undefined;
	const accounts: unknown = typeof instruction === 'object' && instruction !== null ? Reflect.get(instruction, 'accounts') : undefined;
	if (!Array.isArray(accounts)) {
		throw(new Error('the pet server prepared no instruction'));
	}
	const gasLimit = 1_400_000n;
	const fee = info.fee === null ? 0n : BigInt(info.fee.perCall) + BigInt(info.fee.perGas) * gasLimit;
	const callBlock = async (data: Buffer, pays = true) => {
		const head = await reps.getHeadBlock(player);
		const feeOperations: BlockJSONOperations[] = pays ? [{ type: Block.OperationType.SEND, to: Account.fromPublicKeyString(info.sequencer), token: baseToken, amount: fee }] : [];
		return(await new Block.Builder({
			account: player, signer: player, network: KeetaNet.Client.Config.NetworkIDs.test, previous: head?.hash ?? Block.NO_PREVIOUS,
			operations: [...feeOperations, {
				type: Block.OperationType.CONTRACT_CALL,
				contract: Account.fromPublicKeyString(info.contract),
				accounts: accounts.map(meta => ({ owner: Account.fromPublicKeyString(text(meta, 'owner')), id: Buffer.from(text(meta, 'id'), 'hex'), writable: Reflect.get(Object(meta), 'writable') === true })),
				data,
				gasLimit,
				// The sequencer takes only calls with more than the block date tolerance (5 minutes) and a minute left.
				validUntil: new Date(Date.now() + 15 * 60_000)
			}]
		}).seal());
	};
	const name = Buffer.from('Again');
	const length = Buffer.alloc(4);
	length.writeUInt32LE(name.length);
	const adoptAgain = await callBlock(Buffer.concat([Buffer.from([1]), length, name]));
	const adoptedAgain = await post('/api/submit', { blocks: [Buffer.from(adoptAgain.toBytes()).toString('base64')] }, info.sequencerURL);
	const againCalls: unknown = typeof adoptedAgain.data === 'object' && adoptedAgain.data !== null ? Reflect.get(adoptedAgain.data, 'calls') : undefined;
	const againFailure: unknown = Array.isArray(againCalls) ? Reflect.get(Object(againCalls[0]), 'failure') : undefined;
	log('second adoption, sent straight to the sequencer:', adoptedAgain.status, text(againFailure, 'message'));
	if (adoptedAgain.status !== 200 || !text(againFailure, 'message').includes('already have a pet')) {
		throw(new Error('a call the contract refuses did not land as a failed call'));
	}
	spent += fee;

	// A sequencer that charges a fee refuses a call that does not pay it, before anything is voted on.
	if (info.fee !== null) {
		const unpaid = await callBlock(Buffer.from([3]), false);
		await refused('a call without the fee', async () => await post('/api/submit', { blocks: [Buffer.from(unpaid.toBytes()).toString('base64')] }, info.sequencerURL), /pays 0 of the/iu);
	}

	// A signed call changed afterwards no longer carries a valid signature.
	const playBlock = Buffer.from((await callBlock(Buffer.from([3]))).toBytes());
	const tampered = Buffer.from(playBlock);
	const at = tampered.lastIndexOf(Buffer.from([0x04, 0x01, 0x03]));
	if (at < 0) {
		throw(new Error("the play call's data was not found in its block"));
	}
	tampered[at + 2] = 2;
	await refused('a signed call, changed', async () => await post('/api/submit', { blocks: [tampered.toString('base64')] }, info.sequencerURL), /signed block|signature/iu);

	// The same signed call, twice: the first plays, the second extends a head that has moved on.
	const once = await post('/api/submit', { blocks: [playBlock.toString('base64')] }, info.sequencerURL);
	log('play, sent straight to the sequencer:', once.status);
	if (once.status !== 200) {
		throw(new Error(`a valid call was refused: ${JSON.stringify(once.data).slice(0, 200)}`));
	}
	spent += fee;
	await refused('the same signed call, again', async () => await post('/api/submit', { blocks: [playBlock.toString('base64')] }, info.sequencerURL), /already published/iu);

	const { mine: pet, pets } = await sequencer.pets(address);
	log('pet', pet);
	if (pet?.meals !== 1 || pet.plays !== 2 || pet.xp !== 80) {
		throw(new Error('the pet does not show the calls'));
	}
	// The scoreboard lists every pet on the contract, this one with its level and skills.
	const listed = pets.find(entry => entry.owner === address);
	log('pets on the scoreboard', pets.length);
	if (listed?.level !== 2 || listed.skills.smarts !== learns) {
		throw(new Error('the pet is not on the scoreboard as it is'));
	}
	// The pet passes the meal money on: it keeps no WUSD.
	if (await reps.getBalance(info.contract, wusd) !== 0n) {
		throw(new Error('the pet contract kept the meal money'));
	}
	// Every action cost the player the sequencer's fee in KTA, if it charges one (the meal was paid in WUSD).
	const paid = start - await balance();
	log('the player paid', paid.toString(), 'KTA in fees for 5 actions');
	if (paid !== spent) {
		throw(new Error(`the player paid ${paid}, not the ${spent} the fees and the meal come to`));
	}
	log('ok');
	// The KeetaNet client keeps connections open.
	process.exit(0);
}

main().catch((error: unknown) => {
	process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
	process.exit(1);
});
