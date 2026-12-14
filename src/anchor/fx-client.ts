#! /usr/bin/env ts-node

/*
 * Description: Example of using the Keeta Anchor Client to interact with the Test Network Demo FX Anchor
 */

import * as KeetaAnchor from '@keetanetwork/anchor';
import { debugPrintableObject as DPO, getTokenDecimals, getFaucetTokens } from '../helper.js';
import type { TokenAddress } from '@keetanetwork/keetanet-client/lib/account.js';
import * as util from 'util';

const Account = KeetaAnchor.KeetaNet.lib.Account;

const DEBUG = false;
const logger = DEBUG ? { logger: console } : {};
const network = 'test';

async function main() {
	// Generate a random seed and `userAccount` that can perform swaps with the FX Anchor
	const seed = Account.generateRandomSeed({ asString: true });
	const userAccount = Account.fromSeed(seed, 0);

	console.log(`Seed: ${seed}`);
	console.log(`User Account: ${userAccount.publicKeyString.get()}`);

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

	// FX Client to interact with FX HTTP Server
	const fxClient = new KeetaAnchor.FX.Client(userClient, {
		/**
		 * Network Address holds the default Anchor Metadata
		 * This can be changed to a custom root account if setting up custom metadata
		 * For example connecting to a custom FX Anchor
		 */
		root: userClient.networkAddress,
		...logger
	});

	// List all available tokens to swap using the Anchor Resolver
	const availableSwapTokens = await fxClient.resolver.listTokens();
	console.log(`Available Swap Tokens: ${util.inspect(DPO(availableSwapTokens), { depth: 10, colors: true })}`);

	// List all available conversion pairs available for KTA Base Token
	const availableConversions = await fxClient.listPossibleConversions({ from: userClient.baseToken });
	console.log(`Available Conversion Pairs: ${util.inspect(DPO(availableConversions), { depth: 10, colors: true })}`);

	/**
	 * Swap `amount` of `from` into `to` with the first FX provider that quotes it
	 * and return the amount of `to` received.
	 */
	async function swap(from: TokenAddress, to: TokenAddress, amount: bigint): Promise<bigint> {
		// getQuotes returns any FX providers that can fulfil the requested swap
		const fxQuoteWithProviders = await fxClient.getQuotes({
			// Token we want to send
			from,
			// Token we want to receive
			to,
			// Amount to exchange. Token is determined from `affinity`
			amount,
			// Direction of the exchange and what the amount should apply too
			affinity: 'from'
		});

		if (fxQuoteWithProviders === null) {
			throw(new Error(`Failed to get FX Providers for Exchange from ${from.publicKeyString.get()} to ${to.publicKeyString.get()}`));
		}

		// In this example there is only 1 FX provider, so pick the first one
		const fxQuoteProvider = fxQuoteWithProviders[0];
		if (fxQuoteProvider === undefined) {
			throw(new Error('FX Provider is undefined'));
		}
		const quote = fxQuoteProvider.quote;
		console.log(`Exchange Quote: ${util.inspect(DPO(quote), { depth: 4, colors: true })}`);

		/**
		 * Create the exchange from the quote.
		 * With affinity 'from' the provider sets the amount received, so the client requires
		 * `minReceive`: the least of the `to` token we accept.  Here that is the quoted amount.
		 */
		await fxQuoteProvider.createExchange(undefined, {
			limits: { minReceive: BigInt(quote.convertedAmount) }
		});

		return(BigInt(quote.convertedAmount));
	}

	// Get initial balances to compare after the swaps
	const initialBalances = await userClient.allBalances();

	// Swap 1 KTA to USDC
	const usdcLookup = await fxClient.resolver.lookupToken('$USDC');
	if (usdcLookup === null) {
		throw(new Error('Failed to find $USDC in the resolver currency map'));
	}
	const usdcToken = Account.fromPublicKeyString(usdcLookup.token);
	const usdcReceived = await swap(userClient.baseToken, usdcToken, BigInt(1 * 10 ** baseTokenDecimals));
	const afterSwapBalances = await userClient.allBalances();

	/**
	 * Swap the USDC back to KTA, so running the example does not drain the
	 * USDC liquidity of the test network FX Anchor
	 */
	await swap(usdcToken, userClient.baseToken, usdcReceived);
	const finalBalances = await userClient.allBalances();

	console.log(`Initial User Balances: ${util.inspect(DPO(initialBalances), { depth: 4, colors: true })}`);
	console.log(`User Balances after KTA to USDC: ${util.inspect(DPO(afterSwapBalances), { depth: 4, colors: true })}`);
	console.log(`Final User Balances after USDC to KTA: ${util.inspect(DPO(finalBalances), { depth: 4, colors: true })}`);
}

main().then(function() {
	process.exit(0);
}, function(err: unknown) {
	console.error(err);
	process.exit(1);
});
