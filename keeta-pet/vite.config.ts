import preact from '@preact/preset-vite';
import tailwindcss from '@tailwindcss/vite';
import basicSsl from '@vitejs/plugin-basic-ssl';
import { defineConfig } from 'vite';

// The contract sequencer (make sequencer) and the pet server (make server).
const sequencer = process.env['PET_SEQUENCER_URL'] ?? 'http://localhost:3090';
const petServer = process.env['PET_SERVER_URL'] ?? 'http://localhost:3072';

export default defineConfig({
	// Keeta Wallet gives only https pages its provider, so the dApp is served over https, with a self-signed certificate.
	plugins: [preact(), tailwindcss(), basicSsl()],
	server: {
		host: '127.0.0.1',
		port: 3063,
		strictPort: true,
		proxy: {
			'/api': sequencer,
			'/pet': petServer
		}
	},
	preview: {
		port: 4063,
		strictPort: true
	},
	build: {
		outDir: 'build',
		target: 'es2022'
	}
});
