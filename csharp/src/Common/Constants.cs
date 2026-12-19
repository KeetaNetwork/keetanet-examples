namespace KeetaNet.Examples.Common;

/// <summary>Shared constants for keetanet-examples C# samples.</summary>
public static class Constants
{
	public const string NodeApi = "https://rep1.test.network.api.keeta.com/api";

	/// <summary>Every testnet representative API (quorum voting fans out to all four).</summary>
	public static readonly string[] RepresentativeApis =
	[
		"https://rep1.test.network.api.keeta.com/api",
		"https://rep2.test.network.api.keeta.com/api",
		"https://rep3.test.network.api.keeta.com/api",
		"https://rep4.test.network.api.keeta.com/api",
	];

	public const string FaucetUrl = "https://faucet.test.keeta.com";

	public const ulong NetworkId = 1413829460;

	public const string MetadataRoot = "keeta_aj5pgcaced3jjixdn7unsybr4bx2v2p22zyhwubggp3i7474dze3ehhc5b4u4";

	/// <summary>Native KTA base token on Keeta testnet (18 decimal places).</summary>
	public const string BaseTokenAddress = "keeta_anyiff4v34alvumupagmdyosydeq24lc4def5mrpmmyhx3j6vj2uucckeqn52";

	public const string FootprintProviderId = "Footprint";

	public const string KeetaUsdcAsset = "keeta_aosjk5tgpgxr3qazd2abxyhj4srqua5c3xgz4lmgxuyrrwzryiqng4vacgwai";

	public const string KeetaUsdAsset = "keeta_any4zllibya6fum3lsoimxmnmeo57nklxlh4c6d6xosfacarfaa3knkiprkmm";

	public const string BankAccountUsLocation = "bank-account:us";

	public const string BaseSepoliaLocation = "chain:evm:84532";

	public const string ArbitrumSepoliaLocation = "chain:evm:421614";

	public const string ArbitrumUsdcAsset = "evm:0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d";

	public const string KeetaTestNetworkLocation = "chain:keeta:1413829460";

	public const string EvmAnchorProviderId = "evm-anchor";

	/// <summary>Keeta Test Network KYC Root CA — used to verify on-chain KYC certificate chains.</summary>
	public const string KycRootCaPem = """
		-----BEGIN CERTIFICATE-----
		MIIBiDCCAS2gAwIBAgIGAZhi7awAMAsGCWCGSAFlAwQDCjApMScwJQYDVQQDEx5L
		ZWV0YSBUZXN0IE5ldHdvcmsgS1lDIFJvb3QgQ0EwHhcNMjUwODAxMDAwMDAwWhcN
		MjgwODAxMDAwMDAwWjApMScwJQYDVQQDEx5LZWV0YSBUZXN0IE5ldHdvcmsgS1lD
		IFJvb3QgQ0EwNjAQBgcqhkjOPQIBBgUrgQQACgMiAAKK1O9NiYvu2sBYNRPfjOpp
		sNSMZ1lOVn+psFdk3Ugq2qNjMGEwDwYDVR0TAQH/BAUwAwEB/zAOBgNVHQ8BAf8E
		BAMCAMYwHwYDVR0jBBgwFoAUap82oKFjJ2jhIj2CGABULiX4h3owHQYDVR0OBBYE
		FGqfNqChYydo4SI9ghgAVC4l+Id6MAsGCWCGSAFlAwQDCgNIADBFAiEAqnl85S6v
		bw8HLO+YXhnwqq6GmnY+7tCcnwYtoyDzYTMCIEw7ALqHJp0kO9AExm5sSoC7rPOd
		GlX42GsZQW3AJ7Jc
		-----END CERTIFICATE-----
		""";
}
