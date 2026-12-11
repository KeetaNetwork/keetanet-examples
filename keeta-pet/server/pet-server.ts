import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Account, type Block, type ContractsClient, type ContractsProvider, type Instruction, type KeyPairAccount, type UserClient, loadAnchor } from './anchor';
import { CONFIG_ID, type PetAction, SKILLS, type ShopState, actionInstruction, decodePets, decodeShop, initInstruction, openShopInstruction, petsInstruction, restockInstruction, shopInfoInstruction } from './pet-contract';

// The pet server: the dApp's backend, on the test network (or the representatives KEETA_TEST_REPS names on its ID).
// It sets up the game: WUSD, a permissioned test stablecoin (only accounts its issuer grants
// ACCESS may hold it), the shop contract that sells meals for WUSD, and the pet contract, which buys each meal from the
// shop when a player feeds their pet. Then it reads pets, hands out KTA and WUSD, and prepares each player's call block.
// It is not the sequencer: that is a service of its own (the anchor SDK's `keeta-contract serve`), which orders calls to
// any contract that names it and charges each call its fee. This server only reads that fee from the sequencer's
// metadata, to put it in the block. A player's call is a block the player signs in the wallet (keeta_signBlocks),
// carrying the food money, the sequencer's fee and the call itself; that signature is the call's only authorization.

const here = dirname(fileURLToPath(import.meta.url));
const env = process.env;

const PORT = Number(env['PET_SERVER_PORT'] ?? 3072);
// The contract sequencer the pet contract names (make sequencer).
const SEQUENCER_URL = env['PET_SEQUENCER_URL'] ?? 'http://localhost:3090';
// The verifiable builds (make contract), so the deployed code can be checked against its source.
const PROGRAM_DIR = join(here, '../contracts/target/verifiable');
const PET_PROGRAM = resolve(env['PET_PROGRAM'] ?? join(PROGRAM_DIR, 'keeta_pet.so'));
const SHOP_PROGRAM = resolve(env['PET_SHOP_PROGRAM'] ?? join(PROGRAM_DIR, 'keeta_pet_shop.so'));
// Outside the repository: it holds the operator's and the issuer's seeds.
const DATA_DIR = resolve(env['PET_DATA_DIR'] ?? join(homedir(), '.local/state/keeta-pet'));

// WUSD has 6 decimal places, like USD stablecoins. A meal costs 1.50 WUSD.
const WUSD_DECIMALS = 6;
const MEAL_PRICE = BigInt(env['PET_MEAL_PRICE'] ?? '1500000');
// All the WUSD there is (a million), held by its issuer; and what the WUSD route gives a player (25).
const WUSD_SUPPLY = 1_000_000_000_000n;
const WUSD_FAUCET_AMOUNT = 25_000_000n;
// How long a prepared call may wait to run (CONTRACT_CALL validUntil). The sequencer wants 6 minutes of it left, and a
// prepared block lives 5 (PREPARED_TTL_MS), so this leaves time to approve in the wallet.
const CALL_VALID_FOR_MS = 15 * 60_000;
// Meals the shop opens with, and restocks to when it runs low.
const SHOP_STOCK = 1_000n;
// KTA, which has 18 decimal places. The operator pays for everything from what you send it: the deploys, and KTA for the
// issuer's and the sequencer's fees (the sequencer pays the representatives for every staple it publishes) and for
// players who ask.
const KTA = 1_000_000_000_000_000_000n;
const OPERATOR_MINIMUM = 3n * KTA;
const ISSUER_KTA = KTA / 2n;
const SEQUENCER_KTA = KTA;
const PLAYER_KTA = KTA / 2n;
const PREPARED_TTL_MS = 5 * 60 * 1000;
// Gas a call may use: what its dry run used, doubled, so state that grew since does not run it out.
const gasLimitFor = (gasUsed: bigint) => gasUsed * 2n + 10_000n;

class UserError extends Error {}

function log(...parts: unknown[]): void {
	process.stdout.write(`[keeta-pet] ${parts.map(part => typeof part === 'string' ? part : JSON.stringify(part)).join(' ')}\n`);
}

function toJSON(output: unknown): string {
	return(JSON.stringify(output, (_ignoreKey, value: unknown) => typeof value === 'bigint' ? value.toString() : value));
}

function field(body: unknown, name: string): string {
	const value: unknown = typeof body === 'object' && body !== null ? Reflect.get(body, name) : undefined;
	if (typeof value !== 'string' || value === '') {
		throw(new UserError(`${name} is required`));
	}
	return(value);
}

function readJSONFile(path: string): unknown {
	const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
	return(parsed);
}

function record(value: unknown): { [key: string]: unknown } {
	return(typeof value === 'object' && value !== null ? { ...value } : {});
}

interface Deployment {
	/** The network it is on: its first representative */
	network: string
	/** The WUSD token */
	wusd: string
	shop: string
	shopChecksum: string
	/** The pet contract */
	contract: string
	checksum: string
	mealPrice: string
}

interface Prepared {
	unsigned: Awaited<ReturnType<InstanceType<Awaited<ReturnType<typeof loadAnchor>>['KeetaNet']['lib']['Block']['Builder']>['getUnsignedBlock']>>
	expires: number
}

interface Representative {
	key: string
	api: string
	p2p: string
}

/** The sequencer, from the metadata it publishes: its account, its fee, and where to submit blocks. */
interface SequencerInfo {
	sequencer: string
	fee: { token: string; perCall: string; perGas: string } | undefined
	submit: string
}

function parsePetAction(value: unknown): PetAction {
	if (typeof value !== 'object' || value === null || Object.keys(value).length !== 1) {
		throw(new UserError('action must be one pet action'));
	}
	const adopt: unknown = Reflect.get(value, 'adopt');
	if (typeof adopt === 'object' && adopt !== null && typeof Reflect.get(adopt, 'name') === 'string') {
		return({ adopt: { name: String(Reflect.get(adopt, 'name')) }});
	}
	if ('feed' in value) {
		return({ feed: {}});
	}
	if ('play' in value) {
		return({ play: {}});
	}
	const train: unknown = Reflect.get(value, 'train');
	const skill = typeof train === 'object' && train !== null ? SKILLS.find(name => name === Reflect.get(train, 'skill')) : undefined;
	if (skill !== undefined) {
		return({ train: { skill }});
	}
	throw(new UserError(`action must be adopt, feed, play or train (a skill: ${SKILLS.join(', ')})`));
}

/** Most pet accounts one view lists: a call names at most 64 accounts, and the config is one. */
const PETS_PER_VIEW = 63;

/** The test network's own representatives (none), or the ones KEETA_TEST_REPS names on its ID, as keeta-contract reads it. */
function testRepresentatives(): Representative[] {
	const listed = env['KEETA_TEST_REPS'];
	if (listed === undefined || listed === '') {
		return([]);
	}
	const parsed: unknown = JSON.parse(listed);
	if (!Array.isArray(parsed)) {
		throw(new Error('KEETA_TEST_REPS is a JSON list of {"key", "api", "p2p"}'));
	}
	return(parsed.map(rep => ({ key: field(rep, 'key'), api: field(rep, 'api'), p2p: field(rep, 'p2p') })));
}

function sleep(ms: number): Promise<void> {
	return(new Promise(done => setTimeout(done, ms)));
}

async function sequencerInfo(): Promise<SequencerInfo> {
	let metadata: unknown;
	try {
		metadata = await (await fetch(new URL('/serviceMetadata', SEQUENCER_URL))).json();
	} catch (error) {
		throw(new Error(`No contract sequencer at ${SEQUENCER_URL} (${error instanceof Error ? error.message : String(error)}). Start it with "make sequencer" in keetanet-examples/keeta-pet.`));
	}
	const data = record(metadata);
	const fee = record(data['fee']);
	const submit = record(data['operations'])['submit'];
	if (typeof data['sequencer'] !== 'string' || typeof submit !== 'string') {
		throw(new Error(`${SEQUENCER_URL} does not describe a contract sequencer`));
	}
	return({
		sequencer: data['sequencer'],
		fee: typeof fee['token'] === 'string' && typeof fee['perCall'] === 'string' && typeof fee['perGas'] === 'string' ? { token: fee['token'], perCall: fee['perCall'], perGas: fee['perGas'] } : undefined,
		submit
	});
}

/** The operator (deploys and runs the contracts) and WUSD's issuer, from seeds kept outside the repository. */
function serverAccounts(Account: Awaited<ReturnType<typeof loadAnchor>>['KeetaNet']['lib']['Account']): { operator: KeyPairAccount; issuer: KeyPairAccount } {
	const path = join(DATA_DIR, 'accounts.json');
	const seeds = existsSync(path) ? record(readJSONFile(path)) : {};
	let changed = false;
	for (const name of ['operator', 'issuer']) {
		if (typeof seeds[name] !== 'string') {
			seeds[name] = Account.generateRandomSeed({ asString: true });
			changed = true;
		}
	}
	if (changed) {
		writeFileSync(path, JSON.stringify(seeds), { mode: 0o600 });
	}
	return({ operator: Account.fromSeed(field(seeds, 'operator'), 0), issuer: Account.fromSeed(field(seeds, 'issuer'), 0) });
}

async function readBody(request: IncomingMessage): Promise<unknown> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of request) {
		const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
		size += part.length;
		if (size > 64 * 1024) {
			throw(new UserError('The request is too large'));
		}
		chunks.push(part);
	}
	if (chunks.length === 0) {
		return({});
	}
	try {
		const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
		return(parsed);
	} catch {
		throw(new UserError('The request is not JSON'));
	}
}

async function main(): Promise<void> {
	mkdirSync(DATA_DIR, { recursive: true });
	for (const program of [PET_PROGRAM, SHOP_PROGRAM]) {
		if (!existsSync(program)) {
			throw(new Error(`No contract at ${program}. Run "make contract" in keetanet-examples/keeta-pet.`));
		}
	}
	const anchor = await loadAnchor();
	const { KeetaNet } = anchor;
	const { Account, Block, Permissions } = KeetaNet.lib;
	const representatives = testRepresentatives();
	const { operator, issuer } = serverAccounts(Account);
	const sequencer = await sequencerInfo();
	log(`sequencer ${sequencer.sequencer} at ${SEQUENCER_URL}${sequencer.fee === undefined ? ', which charges nothing' : `, charging ${sequencer.fee.perCall} per call and ${sequencer.fee.perGas} per unit of gas limit`}`);

	const userClient = (signer: KeyPairAccount): UserClient => {
		if (representatives.length === 0) {
			return(KeetaNet.UserClient.fromNetwork('test', signer));
		}
		const client = new KeetaNet.Client(representatives.map(rep => ({ key: Account.fromPublicKeyString(rep.key).assertAccount(), endpoints: { api: rep.api, p2p: rep.p2p }})));
		return(new KeetaNet.UserClient({ client, signer, network: KeetaNet.Client.Config.NetworkIDs.test, networkAlias: 'test', usePublishAid: false }));
	};
	const operatorClient = userClient(operator);
	const issuerClient = userClient(issuer);
	const reps = operatorClient.client;
	const baseToken = operatorClient.baseToken;

	// The operator pays for everything, so it waits for the KTA you send it.
	const operatorAddress = operator.publicKeyString.get();
	while (await reps.getBalance(operator, baseToken) < OPERATOR_MINIMUM) {
		log(`send at least ${OPERATOR_MINIMUM / KTA} KTA on the test network to the operator, ${operatorAddress}; checking again in 15 seconds`);
		await sleep(15_000);
	}
	const topUp = async (account: Account, label: string, amount: bigint): Promise<boolean> => {
		if (await reps.getBalance(account, baseToken) >= amount / 2n) {
			return(false);
		}
		log(`sending the ${label} ${account.publicKeyString.get()} KTA from the operator`);
		await operatorClient.send(account, amount, baseToken);
		return(true);
	};
	await topUp(issuer, 'WUSD issuer', ISSUER_KTA);
	// The sequencer pays the representatives' fees for every staple it publishes, which is every contract call.
	await topUp(Account.fromPublicKeyString(sequencer.sequencer).assertAccount(), 'sequencer', SEQUENCER_KTA);

	const operatorContracts: ContractsClient = new anchor.Client(operatorClient, { account: operator, root: Account.fromPublicKeyString(sequencer.sequencer) });
	const provider: ContractsProvider = new anchor.Provider('sequencer', { sequencer: sequencer.sequencer, ...(sequencer.fee !== undefined ? { fee: sequencer.fee } : {}), operations: { submit: sequencer.submit }}, operatorContracts);
	const prepared = new Map<string, Prepared>();

	// A deployment belongs to the network it was made on: other representatives (a new network) mean new contracts.
	const networkID = representatives[0]?.key ?? 'test';
	const deploymentPath = join(DATA_DIR, 'deployment.json');
	const stored = existsSync(deploymentPath) ? record(readJSONFile(deploymentPath)) : {};
	const saved = (name: string): string | undefined => stored['network'] === networkID && typeof stored[name] === 'string' ? stored[name] : undefined;

	// WUSD: a token whose holders need ACCESS from its issuer (its default permission grants nothing), as a regulated
	// stablecoin's would. The issuer holds the supply.
	let wusdAddress = saved('wusd');
	if (wusdAddress === undefined || (await reps.getAccountInfo(wusdAddress)).info.name !== 'WUSD') {
		log('creating WUSD');
		const token = (await issuerClient.generateIdentifier(Account.AccountKeyAlgorithm.TOKEN)).account;
		const builder = issuerClient.initBuilder();
		builder.setInfo({
			name: 'WUSD',
			description: 'Wrapped USD: a test stablecoin for Keeta Pet',
			metadata: Buffer.from(JSON.stringify({ decimalPlaces: WUSD_DECIMALS })).toString('base64'),
			defaultPermission: new Permissions([])
		}, { account: token });
		// Minted into the token's own account, then (once that is published) sent from it to the issuer.
		builder.modifyTokenSupply(WUSD_SUPPLY, { account: token });
		await issuerClient.publishBuilder(builder);
		await issuerClient.send(issuer, WUSD_SUPPLY, token, undefined, { account: token });
		wusdAddress = token.publicKeyString.get();
	}
	const wusd = Account.fromPublicKeyString(wusdAddress).assertKeyType(Account.AccountKeyAlgorithm.TOKEN);
	const hasAccess = async (account: Account): Promise<boolean> => (await reps.listACLsByPrincipal(account, [wusd])).some(row => row.entity.comparePublicKey(wusd) && row.permissions.has(['ACCESS']));
	const grantAccess = async (account: Account, label: string): Promise<void> => {
		if (!await hasAccess(account)) {
			log(`granting the ${label} ${account.publicKeyString.get()} ACCESS to WUSD`);
			await issuerClient.updatePermissions(account, new Permissions(['ACCESS']), undefined, Block.AdjustMethod.ADD, { account: wusd });
		}
	};

	// The shop, and the pet that buys from it, unless this network already has them as built.
	const deployed = async (address: string | undefined, checksum: string): Promise<boolean> => address !== undefined && (await operatorContracts.getContract(address).catch(() => null))?.codeHash === checksum;
	const shopProgram = readFileSync(SHOP_PROGRAM);
	const shopChecksum = createHash('sha256').update(shopProgram).digest('hex');
	let shop = saved('shop');
	let shopChanged = false;
	if (!await deployed(shop, shopChecksum) || saved('wusd') !== wusdAddress || saved('mealPrice') !== MEAL_PRICE.toString()) {
		log('deploying the shop contract');
		shop = (await operatorContracts.deploy({ code: shopProgram, sequencer: sequencer.sequencer, admin: operator.publicKeyString.get() })).contract;
		// Opening it runs its first call: meals at MEAL_PRICE of WUSD; the operator becomes its admin.
		await provider.call({ instruction: openShopInstruction(shop, wusd, MEAL_PRICE, SHOP_STOCK) });
		shopChanged = true;
	}
	const shopContract = shop ?? '';
	await grantAccess(Account.fromPublicKeyString(shopContract), 'shop');
	log(`shop contract ${shopContract}`);

	const program = readFileSync(PET_PROGRAM);
	const checksum = createHash('sha256').update(program).digest('hex');
	let contract = saved('contract');
	if (shopChanged || !await deployed(contract, checksum)) {
		log('deploying the pet contract');
		contract = (await operatorContracts.deploy({ code: program, sequencer: sequencer.sequencer, admin: operator.publicKeyString.get() })).contract;
		// Deploying runs no code: the operator names the shop, and so becomes the pet contract's admin.
		const initialized = await provider.call({ instruction: initInstruction(contract, Account.fromPublicKeyString(shopContract)) });
		log(`initialized with gas ${initialized.gasUsed}`);
	}
	const petContract = contract ?? '';
	await grantAccess(Account.fromPublicKeyString(petContract), 'pet contract');
	log(`pet contract ${petContract}`);
	const deployment: Deployment = { network: networkID, wusd: wusdAddress, shop: shopContract, shopChecksum, contract: petContract, checksum, mealPrice: MEAL_PRICE.toString() };
	writeFileSync(deploymentPath, JSON.stringify(deployment, null, '\t'));

	// The shop as of now: price, stock and takings, through its Info view.
	const shopState = async (): Promise<ShopState> => decodeShop(KeetaNet, (await operatorContracts.simulate({ instruction: shopInfoInstruction(shopContract) })).returnData);
	const restock = async (): Promise<void> => {
		const state = await shopState();
		if (state.stock < SHOP_STOCK / 10n) {
			log(`restocking the shop (${state.stock} meals left)`);
			await provider.call({ instruction: restockInstruction(shopContract, SHOP_STOCK - state.stock) });
		}
	};
	await restock();

	// Every pet, as of now: the contract's accounts other than its config, through its Pets view, run read-only by a representative.
	const allPets = async () => {
		const ids: string[] = [];
		for (let startAfter: string | undefined; ;) {
			const page = await operatorContracts.listState(petContract, { limit: 200, ...(startAfter === undefined ? {} : { startAfter }) });
			ids.push(...page.map(entry => entry.id).filter(id => id !== CONFIG_ID));
			if (page.length < 200) {
				break;
			}
			startAfter = page[page.length - 1]?.id;
		}
		const views = [];
		for (let start = 0; start < ids.length; start += PETS_PER_VIEW) {
			const view = await operatorContracts.simulate({ instruction: petsInstruction(petContract, ids.slice(start, start + PETS_PER_VIEW)) });
			views.push(...decodePets(KeetaNet, view.returnData));
		}
		return(views);
	};

	const accountIn = (body: unknown): KeyPairAccount => {
		try {
			return(Account.fromPublicKeyString(field(body, 'account')).assertAccount());
		} catch (error) {
			throw(new UserError(error instanceof Error ? error.message : String(error)));
		}
	};

	const routes: { [route: string]: (body: unknown) => Promise<unknown> } = {
		'GET /pet/info': async () => {
			const state = await shopState();
			return({
				network: 'test',
				sequencer: sequencer.sequencer,
				sequencerURL: SEQUENCER_URL,
				fee: sequencer.fee ?? null,
				operator: operator.publicKeyString.get(),
				contract: petContract,
				shop: shopContract,
				baseToken: baseToken.publicKeyString.get(),
				wusd: { token: wusdAddress, symbol: 'WUSD', decimalPlaces: WUSD_DECIMALS, issuer: issuer.publicKeyString.get() },
				mealPrice: state.price,
				stock: state.stock,
				sold: state.sold,
				representatives
			});
		},
		// Every pet, and the caller's own (if `owner` is given), as of now.
		'POST /pet/pets': async body => {
			const owner = record(body)['owner'];
			const pets = await allPets();
			return({ pets, mine: typeof owner === 'string' ? pets.find(pet => pet.owner === owner) ?? null : null });
		},
		// KTA for a player's fees, from the operator's.
		'POST /pet/faucet': async body => {
			const account = accountIn(body);
			const sent = await topUp(account, 'player', PLAYER_KTA);
			return({ sent: sent ? PLAYER_KTA : 0n, balance: await reps.getBalance(account, baseToken) });
		},
		// WUSD for a player's meals: the issuer grants the player ACCESS (WUSD's holders need it), then sends some.
		'POST /pet/wusd': async body => {
			const account = accountIn(body);
			await grantAccess(account, 'player');
			let sent = 0n;
			if (await reps.getBalance(account, wusd) < MEAL_PRICE * 4n) {
				log(`sending the player ${account.publicKeyString.get()} WUSD`);
				await issuerClient.send(account, WUSD_FAUCET_AMOUNT, wusd);
				sent = WUSD_FAUCET_AMOUNT;
			}
			return({ sent, balance: await reps.getBalance(account, wusd), access: true });
		},
		// Whether an account may hold WUSD, and how much it has.
		'POST /pet/wallet': async body => {
			const account = accountIn(body);
			return({ access: await hasAccess(account), wusd: await reps.getBalance(account, wusd), kta: await reps.getBalance(account, baseToken) });
		},
		// Builds the player's block for a pet action: the food money (to feed), the sequencer's fee, then the call. The
		// wallet signs it with keeta_signBlocks; nothing is signed or published here. A dry run first, so a call the
		// contract would refuse never reaches the wallet: sent to the sequencer, it would land as a failed call, and
		// still cost its fee and gas.
		'POST /pet/prepare': async body => {
			const account = accountIn(body);
			let action: PetAction;
			try {
				action = parsePetAction(record(body)['action']);
			} catch (error) {
				throw(new UserError(error instanceof Error ? error.message : String(error)));
			}
			const instruction: Instruction = actionInstruction(petContract, account, action, shopContract);
			// Feeding pays the meal's price in WUSD, which the pet passes on to the shop. Say so plainly before the dry run.
			let funds: { token: string; amount: string }[] = [];
			if ('feed' in action) {
				await restock();
				const { price } = await shopState();
				if (!await hasAccess(account)) {
					throw(new UserError('You may not hold WUSD yet: get some with "Get WUSD", and its issuer grants you ACCESS.'));
				}
				if (await reps.getBalance(account, wusd) < price) {
					throw(new UserError(`A meal costs ${price} atomic WUSD, more than you have: get some with "Get WUSD".`));
				}
				funds = [{ token: wusdAddress, amount: price.toString() }];
			}

			let gasUsed: bigint;
			try {
				gasUsed = (await operatorContracts.simulate({ instruction, caller: account.publicKeyString.get(), funds: funds.map(entry => ({ token: entry.token, amount: BigInt(entry.amount) })) })).gasUsed;
			} catch (error) {
				throw(new UserError(error instanceof Error ? error.message : String(error)));
			}
			const gasLimit = gasLimitFor(gasUsed);
			// The sequencer's fee, as it publishes it: it refuses a block that pays less.
			const fee = provider.feeFor(gasLimit);

			const head = await reps.getHeadBlock(account);
			const builder = new Block.Builder();
			builder.network = operatorClient.network;
			builder.account = account;
			builder.signer = account;
			builder.previous = head?.hash.toString() ?? Block.NO_PREVIOUS;
			builder.date = new Date();
			// The call's funds wait in its escrow account, named by the caller, its block's previous and the call's
			// index, until the sequencer's staple running the call takes them (as anchor's ContractsClient.callBlock).
			const pays = fee !== undefined && fee.amount > 0n;
			const callIndex = funds.length + (pays ? 1 : 0);
			const escrow = KeetaNet.lib.Contract.escrowAddress(account, head?.hash ?? Block.Hash.getAccountOpeningHash(account), callIndex);
			for (const entry of funds) {
				builder.addOperation({ type: Block.OperationType.SEND, to: escrow, amount: BigInt(entry.amount), token: Account.fromPublicKeyString(entry.token).assertKeyType(Account.AccountKeyAlgorithm.TOKEN) });
			}
			if (pays) {
				builder.addOperation({ type: Block.OperationType.SEND, to: Account.fromPublicKeyString(fee.sequencer), amount: fee.amount, token: Account.fromPublicKeyString(fee.token).assertKeyType(Account.AccountKeyAlgorithm.TOKEN) });
			}
			builder.addOperation({
				type: Block.OperationType.CONTRACT_CALL,
				contract: Account.fromPublicKeyString(petContract),
				accounts: instruction.accounts.map(meta => ({ owner: Account.fromPublicKeyString(meta.owner), id: Buffer.from(meta.id, 'hex'), writable: meta.writable })),
				data: Buffer.from(instruction.data, 'base64'),
				gasLimit,
				// The sequencer takes only calls with more than the block date tolerance (5 min) plus a minute left.
				validUntil: new Date(Date.now() + CALL_VALID_FOR_MS)
			});
			const unsigned = await builder.getUnsignedBlock();
			const digest = unsigned.hash.toString().toUpperCase();

			const now = Date.now();
			for (const [key, entry] of prepared) {
				if (entry.expires < now) {
					prepared.delete(key);
				}
			}
			prepared.set(digest, { unsigned, expires: now + PREPARED_TTL_MS });
			return({
				instruction,
				unsignedBlock: Buffer.from(unsigned.toBytes()).toString('base64'),
				digest,
				funds,
				gasUsed: gasUsed.toString(),
				gasLimit: gasLimit.toString(),
				fee: (fee?.amount ?? 0n).toString()
			});
		},
		// Attaches the wallet's signature. The Block constructor checks it against the signer and the hash. The sealed
		// block then goes to the sequencer, POST /api/submit, like any caller's.
		'POST /pet/seal': async body => {
			const digest = field(body, 'digest').toUpperCase();
			const signature = field(body, 'signature');
			const entry = prepared.get(digest);
			// Expired entries are only swept when the next block is prepared, so the time is checked here too.
			if (entry === undefined || entry.expires < Date.now()) {
				prepared.delete(digest);
				throw(new UserError('That block expired; try again'));
			}
			const unsignedJSON = entry.unsigned.toJSON();
			let block: Block;
			try {
				block = entry.unsigned.version === 1
					? new Block({ ...unsignedJSON, signature })
					: new Block({ ...unsignedJSON, signatures: [signature] });
			} catch (error) {
				throw(new UserError(`The signature does not match the block: ${error instanceof Error ? error.message : String(error)}`));
			}
			prepared.delete(digest);
			return({ block: Buffer.from(block.toBytes()).toString('base64') });
		}
	};

	const server = createServer((request: IncomingMessage, response: ServerResponse) => {
		const route = routes[`${request.method ?? ''} ${(request.url ?? '').split('?')[0] ?? ''}`];
		const reply = (status: number, output: unknown) => {
			response.writeHead(status, { 'content-type': 'application/json' });
			response.end(toJSON(output));
		};
		if (route === undefined) {
			reply(404, { ok: false, error: 'Not found' });
			return;
		}
		void (async () => {
			try {
				reply(200, { ok: true, ...record(await route(await readBody(request))) });
			} catch (error) {
				const user = error instanceof UserError;
				if (!user) {
					log('error:', error instanceof Error ? error.stack ?? error.message : String(error));
				}
				reply(user ? 400 : 500, { ok: false, error: error instanceof Error ? error.message : String(error) });
			}
		})();
	});
	server.listen(PORT, 'localhost', () => {
		log(`pet server listening on http://localhost:${PORT}/`);
	});

	const stop = () => {
		server.close(() => process.exit(0));
	};
	process.on('SIGINT', stop);
	process.on('SIGTERM', stop);
}

main().catch((error: unknown) => {
	process.stderr.write(`[keeta-pet] ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
	process.exit(1);
});
