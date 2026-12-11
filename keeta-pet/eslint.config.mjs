import keetanetworkConfig from '@keetanetwork/eslint-config-typescript';

// The shared configuration's TypeScript rules apply to .ts files; the dApp's components are .tsx.
const withTSX = keetanetworkConfig.map(function(config) {
	if (Array.isArray(config.files) && config.files.length === 1 && config.files[0] === '**/*.ts') {
		return({ ...config, files: ['**/*.ts', '**/*.tsx'] });
	}
	return(config);
});

export default [
	{
		ignores: ['build/**', 'node_modules/**', 'contracts/**', 'contract-tests/**']
	},
	...withTSX,
	{
		// As the rest of this repository is written.
		files: ['**/*.{ts,tsx}', '**/*.{js,cjs,mjs}'],
		rules: {
			'@stylistic/quotes': ['error', 'single', { avoidEscape: true }],
			'@stylistic/semi': ['error', 'always']
		}
	}
];
