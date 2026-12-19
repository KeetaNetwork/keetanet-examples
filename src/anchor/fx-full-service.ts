#! /usr/bin/env ts-node

/*
 * Description: Example of using the Keeta Anchor FX Server and Client through the full exchange process.
 */

import * as KeetaAnchor from '@keetanetwork/anchor';
import { debugPrintableObject as DPO, getFaucetTokens, getTokenDecimals } from '../helper.js';
import { KeetaNetFXAnchorHTTPServer } from '@keetanetwork/anchor/services/fx/server.js';
import type { TokenAddress } from '@keetanetwork/keetanet-client/lib/account.js';
import * as util from 'util';

const Account = KeetaAnchor.KeetaNet.lib.Account;

const DEBUG = false;
const logger = DEBUG ? { logger: console } : {};
const network = 'test';

/**
 * Summarize the SEND and RECEIVE operations of a swap block
 */
function describeSwapOperations(block: InstanceType<typeof KeetaAnchor.KeetaNet.lib.Block>) {
	const OperationType = KeetaAnchor.KeetaNet.lib.Block.OperationType;
	return(block.operations.map(function(operation) {
		switch (operation.type) {
			case OperationType.SEND:
				return({ type: 'SEND', to: operation.to.publicKeyString.get(), token: operation.token.publicKeyString.get(), amount: operation.amount });
			case OperationType.RECEIVE:
				return({ type: 'RECEIVE', from: operation.from.publicKeyString.get(), token: operation.token.publicKeyString.get(), amount: operation.amount, exact: operation.exact });
			default:
				return({ type: OperationType[operation.type] });
		}
	}));
}

async function main() {
	/**
	 * Generate a random seed to base the accounts on, these accounts are
	 * `userAccount` is a user account that creates two tokens and can perform swaps with the FX Anchor
	 * `liqudityProvider` is the account which holds the FX Anchor liquidity
	 */
	const seed = Account.generateRandomSeed({ asString: true });
	const userAccount = Account.fromSeed(seed, 0);
	const liquidityProvider = Account.fromSeed(seed, 1);

	console.log(`Seed: ${seed}`);
	console.log(`User Account: ${userAccount.publicKeyString.get()}`);
	console.log(`Liquidity FX Provider: ${liquidityProvider.publicKeyString.get()}`);

	// Create UserClient for Network and User Account
	await using userClient = KeetaAnchor.KeetaNet.UserClient.fromNetwork(network, userAccount);

	const baseTokenDecimals = await getTokenDecimals(network);
	if (baseTokenDecimals === null) {
		throw(new Error(`Failed to get Base Token Decimals for Network: ${network}`));
	}

	// Get Tokens from the Faucet for Fees
	const faucetRequest = await getFaucetTokens(userAccount, network);

	if (!faucetRequest) {
		throw(new Error('Failed to get Faucet Tokens'));
	}

	/**
	 * Create 2 tokens for the FX Anchor to operate on, 1 to swap for the other
	 * TKNA: The token the user account initially has
	 * TKNB: The token the user account wants to receive
	 */
	const { account: token1 } = await userClient.generateIdentifier(Account.AccountKeyAlgorithm.TOKEN);
	const { account: token2 } = await userClient.generateIdentifier(Account.AccountKeyAlgorithm.TOKEN);
	if (!token1.isToken() || !token2.isToken()) {
		// basic type narrowing for AccountKeyAlgorithm.TOKEN
		throw(new Error('Tokens Should be TOKEN Key Algorithm'));
	}

	const initialTokenSupply = 5000n;

	// Create a builder to construct the blocks
	const builder = userClient.initBuilder();

	// Set token info and metadata with base permission of ACCESS for anyone to use the token
	const token1Info = { token: token1, name: 'TKNA', decimalPlaces: 6 };
	const token2Info = { token: token2, name: 'TKNB', decimalPlaces: 2 };
	for (const tokenInfo of [token1Info, token2Info]) {
		const basicMetadata = Buffer.from(JSON.stringify({ decimalPlaces: tokenInfo.decimalPlaces }), 'utf-8').toString('base64');
		builder.setInfo({
			name: tokenInfo.name,
			description: `Example Token ${tokenInfo.name}`,
			metadata: basicMetadata,
			defaultPermission: new KeetaAnchor.KeetaNet.lib.Permissions(['ACCESS'])
		}, { account: tokenInfo.token });

		// Setup Initial Token Supplies and Distribute Amounts to Liquidity Pool
		builder.modifyTokenSupply(initialTokenSupply * BigInt((10 ** tokenInfo.decimalPlaces)), { account: tokenInfo.token });

		/**
		 * Compute blocks to ensure token supply is added before sending.
		 * The builder does not always guarantee correct order so we compute the supply blocks to ensure they come first
		 */
		await builder.computeBlocks();
		builder.send(liquidityProvider, 1000n * BigInt((10 ** tokenInfo.decimalPlaces)), tokenInfo.token, undefined, { account: tokenInfo.token });
	}

	// Send some TKNA Supply to user account
	builder.send(userAccount, 200n * BigInt((10 ** token1Info.decimalPlaces)), token1, undefined, { account: token1 });

	// Send some KTA Base Token to the liquidity provider so it can pay fees
	builder.send(liquidityProvider, 2n * (10n ** BigInt(baseTokenDecimals)), userClient.baseToken);

	// Compute Final Blocks
	await builder.computeBlocks();

	console.log(`$TKNA Token: ${token1.publicKeyString.get()}`);
	console.log(`$TKNB Token: ${token2.publicKeyString.get()}`);
	console.log(`Token Setup Blocks: ${[builder.blocks.map(block => block.hash.toString())]}`);

	// Publish builder blocks to the network
	await builder.publish();

	await using liquidityProviderUserClient = KeetaAnchor.KeetaNet.UserClient.fromNetwork(network, liquidityProvider);
	// Setup FX Anchor HTTP Server
	await using fxServer = new KeetaNetFXAnchorHTTPServer({
		...logger,
		account: liquidityProvider,
		quoteSigner: liquidityProvider,
		client: liquidityProviderUserClient,
		fx: {
			/**
			 * Example function to calculate the rate
			 * This is purely an example and should not be used in a production scenario
			 * Decimals for both tokens involved in the swap should be consider
			 * As well as any other factors that should affect the conversion rate
			 * like external pricing, constant product formulae etc
			 */
			getConversionRateAndFee: async function(request) {
				const pairRatio = 10n ** 4n;
				const ratePrecision = 8;
				let rate = 0.88;
				// Affinity could be 'from' or 'to' and can change which direction the rate should be calculated
				if (request.affinity === 'to') {
					rate = 1 / rate;
				}

				/**
				 * Convert the request amount to bigint
				 * Convert the rate to a scaled precision rate to ensure no precision is lost during the conversion
				 */
				const scaledRate = Math.round((rate * (10 ** ratePrecision)));
				let convertedAmount = (BigInt(request.amount) * BigInt(scaledRate)) / BigInt((10 ** ratePrecision));
				if (request.affinity === 'to') {
					convertedAmount = convertedAmount * pairRatio;
				} else {
					convertedAmount = convertedAmount / pairRatio;
				}

				return({
					account: liquidityProvider,
					convertedAmount: convertedAmount,
					cost: {
						amount: 0n,
						token: userClient.baseToken
					}
				});
			}
		}
	});

	// Start the HTTP Server - getEstimate, getQuote, createExchange and getExchangeStatus endpoints are already defined in the KeetaNetFxAnchorHTTPServer class
	await fxServer.start();
	const fxServerURL = fxServer.url;

	// Set the Anchor Root Metadata
	await userClient.setInfo({
		description: 'FX Anchor Test Root',
		name: 'TEST',
		metadata: KeetaAnchor.lib.Resolver.Metadata.formatMetadata({
			version: 1,
			currencyMap: {
				'$TKNA': token1.publicKeyString.get(),
				'$TKNB': token2.publicKeyString.get()
			},
			services: {
				fx: {
					Test: {
						from: [
							{
								currencyCodes: [token1.publicKeyString.get()],
								to: [token2.publicKeyString.get()]
							},
							{
								currencyCodes: [token2.publicKeyString.get()],
								to: [token1.publicKeyString.get()]
							}
						],
						operations: {
							getEstimate: `${fxServerURL}/api/getEstimate`,
							getQuote: `${fxServerURL}/api/getQuote`,
							createExchange: `${fxServerURL}/api/createExchange`,
							getExchangeStatus: `${fxServerURL}/api/getExchangeStatus/{exchangeID}`
						}
					}
				}
			}
		})
	});

	// FX Client to interact with FX HTTP Server
	const fxClient = new KeetaAnchor.FX.Client(userClient, {
		root: userAccount,
		signer: userAccount,
		account: userAccount,
		...logger
	});

	// Get initial balances for User Account before the swap occurs to compare
	const initialBalances = await userClient.allBalances();

	// Details of the swap request we want to make
	const swapRequest: { from: TokenAddress, to: TokenAddress, amount: bigint, affinity: 'from' | 'to' } = {
		// Token we want to send
		from: token1,
		// Token we want to receive
		to: token2,
		// Amount to exchange. Token is determined from `affinity`
		amount: (100n * BigInt((10 ** token1Info.decimalPlaces))),
		// Direction of the exchange and what the amount should apply too
		affinity: 'from'
	}

	// getQuotes returns any FX providers that can fulfil the requested swap
	const fxQuoteWithProviders = await fxClient.getQuotes(swapRequest);
	if (fxQuoteWithProviders === null) {
		throw(new Error('Failed to get FX Providers for Exchange'));
	}

	// In this example there is only 1 FX provider, so pick the first one
	const fxQuoteProvider = fxQuoteWithProviders[0];
	if (fxQuoteProvider === undefined) {
		throw(new Error('FX Provider is undefined'));
	}
	const quote = fxQuoteProvider.quote;
	console.log(`Exchange Quote: ${util.inspect(DPO(quote), { depth: 4, colors: true })}`);

	// Create the swap request block.  Defined amount being sent from our account
	const from = { account: userAccount, token: swapRequest.from, amount: BigInt(swapRequest.amount) };

	// Define amount to be received/swapped with the FX provider using the converted amount provided in the quote
	const to = { account: quote.account, token: swapRequest.to, amount: BigInt(quote.convertedAmount) };
	/**
	 * Create the swap block.
	 * The block SENDs `from` to the FX provider and RECEIVEs `to` from it, so it can only be
	 * published together with a block from the FX provider that sends the converted amount.
	 * This is optional and will be handled by the FX Client automatically
	 * If the block is not provided, the FX Client will use initial quote request parameters to create one
	 */
	const createSwapBlock = await userClient.createSwapRequest({ from, to });
	await fxQuoteProvider.createExchange(createSwapBlock);

	/**
	 * The FX provider publishes its own block together with ours.  Its block SENDs the converted
	 * amount to us and RECEIVEs exactly what our block sends, so neither block can be published alone.
	 */
	const OperationType = KeetaAnchor.KeetaNet.lib.Block.OperationType;
	const liquidityProviderChain = await userClient.client.getChain(liquidityProvider, { depth: 5 });
	const liquidityProviderSwapBlock = liquidityProviderChain.find(function(block) {
		return(block.operations.some(function(operation) {
			return(operation.type === OperationType.SEND && operation.to.comparePublicKey(userAccount) && operation.token.comparePublicKey(token2));
		}));
	});
	if (liquidityProviderSwapBlock === undefined) {
		throw(new Error('Failed to get the Liquidity Provider swap block'));
	}
	console.log(`User Swap Block Operations: ${util.inspect(describeSwapOperations(createSwapBlock), { depth: 4, colors: true })}`);
	console.log(`Liquidity Provider Swap Block Operations: ${util.inspect(describeSwapOperations(liquidityProviderSwapBlock), { depth: 4, colors: true })}`);

	// Get final balances to compare after swap
	const finalBalances = await userClient.allBalances();
	const liquidityBalances = await userClient.client.getAllBalances(liquidityProvider);

	console.log(`Initial User Balances: ${util.inspect(DPO(initialBalances), { depth: 4, colors: true })}`);
	console.log(`Final User Balances: ${util.inspect(DPO(finalBalances), { depth: 4, colors: true })}`);
	console.log(`Liquidity Provider Final Balances: ${util.inspect(DPO(liquidityBalances), { depth: 4, colors: true })}`);
}

main().then(function() {
	process.exit(0);
}, function(err: unknown) {
	console.error(err);
	process.exit(1);
});
