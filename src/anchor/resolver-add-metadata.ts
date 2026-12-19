#! /usr/bin/env ts-node

/*
 * Description: Example of Using the Keeta Anchor Client to add Custom Anchor Resolver Metadata.
 */

import * as KeetaAnchor from '@keetanetwork/anchor';
import { getFaucetTokens } from '../helper.js';
import * as util from 'util';

const Account = KeetaAnchor.KeetaNet.lib.Account;

const network = 'test';
const fxServerURL = 'http://localhost:8080';

async function main() {
	const seed = Account.generateRandomSeed({ asString: true });
	const userAccount = Account.fromSeed(seed, 0);

	// Create UserClient for Network and User Account
	await using userClient = KeetaAnchor.KeetaNet.UserClient.fromNetwork(network, userAccount);

	// Get Tokens from the Faucet to pay the fee for publishing the metadata
	const faucetRequest = await getFaucetTokens(userAccount, network);
	if (!faucetRequest) {
		throw(new Error('Failed to get Faucet Tokens'));
	}

	const ktaToken = 'keeta_anyiff4v34alvumupagmdyosydeq24lc4def5mrpmmyhx3j6vj2uucckeqn52';
	const usdcToken = 'keeta_aosjk5tgpgxr3qazd2abxyhj4srqua5c3xgz4lmgxuyrrwzryiqng4vacgwai';
	const eurcToken = 'keeta_aogdlknya2kklogum3uwblyeycc6dwtygzu77gdnip2nfsqcfmirvqklrdmes';

	// Set the Anchor Root Metadata
	await userClient.setInfo({
		description: 'FX Anchor Test Root',
		name: 'TEST',
		metadata: KeetaAnchor.lib.Resolver.Metadata.formatMetadata({
			version: 1,
			currencyMap: {
				'$KTA': ktaToken,
				'$USDC': usdcToken,
				'$EURC': eurcToken
			},
			services: {
				fx: {
					Test: {
						from: [
							{
								currencyCodes: [ktaToken],
								to: [usdcToken, eurcToken]
							},
							{
								currencyCodes: [usdcToken],
								to: [ktaToken, eurcToken]
							},
							{
								currencyCodes: [eurcToken],
								to: [ktaToken, usdcToken]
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

	const resolver = new KeetaAnchor.lib.Resolver({
		root: userAccount,
		client: userClient,
		trustedCAs: []
	});

	const metadata = await resolver.getRootMetadata();
	const resolvedMetadata = await KeetaAnchor.lib.Resolver.Metadata.fullyResolveValuizable(metadata);

	console.debug('Network Alias:', network);
	console.debug('User Account:', userAccount.publicKeyString.get());
	console.log(util.inspect(resolvedMetadata, { depth: 10, colors: true }));
}

main().then(function() {
	process.exit(0);
}, function(err: unknown) {
	console.error(err);
	process.exit(1);
});
