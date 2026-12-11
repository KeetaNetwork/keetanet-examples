# The accounts' seeds and the deployment: outside the repository.
PET_DATA_DIR ?= $(HOME)/.local/state/keeta-pet
SEQUENCER_DATA_DIR ?= $(HOME)/.local/state/keeta-sequencer
SEQUENCER_PORT ?= 3090
VERIFIER_DATA_DIR ?= $(HOME)/.local/state/keeta-verifier
VERIFIER_PORT ?= 3091
# keeta-contract, from @keetanetwork/anchor: builds, deploys, calls, and runs the sequencer and the verifier. Every command
# runs on the test network; KEETA_TEST_REPS, in the environment, points it at other representatives on the test network's ID.
KEETA_CONTRACT ?= npx keeta-contract

all: build

# Everything, for trying the game (see up.sh). BUILD=1 rebuilds the contracts.
up: node_modules
	@bash ./up.sh

help:
	@echo "Usage: make [target]"
	@echo ""
	@echo "Targets:"
	@echo "  up                    - Runs everything (sequencer, verifier, pet server, dApp); Ctrl-C stops it"
	@echo "  contract              - Builds the pet and shop contracts in the pinned build image (Docker)"
	@echo "  test-contracts        - Runs the contracts on the contract engine (needs the platform tools' cargo-build-sbf)"
	@echo "  sequencer             - Runs a contract sequencer on the test network (keeta-contract serve)"
	@echo "  server                - Runs the pet server (deploys the contracts, reads pets, prepares calls)"
	@echo "  verifier              - Runs a contract verifier on the test network"
	@echo "  verify-contract       - Asks the verifier to check the deployed pet and shop contracts against contracts/"
	@echo "  dev                   - Runs the dApp on https://127.0.0.1:3063"
	@echo "  smoke                 - Plays the game against a running pet server and sequencer"
	@echo "  build                 - Builds the dApp into build/"
	@echo "  do-lint               - Runs eslint"
	@echo "  do-type-check         - Runs tsc"
	@echo "  clean                 - Removes build artifacts"

node_modules/.done: package.json
	npm install
	@touch node_modules/.done

node_modules: node_modules/.done
	@touch node_modules

# The contracts (the pet, and the shop it buys food from), built in the anchor SDK's pinned build image (Docker), so
# anyone building the same source gets the same programs and can check them against the deployed contracts' code hashes.
# The pet server deploys these builds.
PET_PROGRAM_DIR := $(CURDIR)/contracts/target/verifiable
PET_CONTRACTS := keeta-pet-shop keeta-pet

contract: node_modules
	for package in $(PET_CONTRACTS); do \
		$(KEETA_CONTRACT) build --verifiable --source $(CURDIR)/contracts --manifest-path Cargo.toml \
			--package $$package --out-dir $(PET_PROGRAM_DIR) || exit 1; \
	done

# The engine runs the contracts as a representative does; the tests build them with the platform tools first.
test-contracts:
	cd contracts && cargo test --locked
	cd contract-tests && cargo test

# A contract verifier. It accepts a local directory as the source, as nothing needs to be committed for a demonstration.
verifier: node_modules
	KEETA_SEED="$$(node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))')" \
		KEETA_SEQUENCER_URL=http://localhost:$(SEQUENCER_PORT) \
		$(KEETA_CONTRACT) verifier --port $(VERIFIER_PORT) --data $(VERIFIER_DATA_DIR) --allow-local-sources

# Ask the verifier to check the deployed pet and shop contracts against this checkout's contracts/.
verify-contract:
	@for entry in contract=keeta-pet shop=keeta-pet-shop; do \
		key="$$(echo $$entry | cut -d= -f1)"; package="$$(echo $$entry | cut -d= -f2)"; \
		contract="$$(node -p "JSON.parse(require('fs').readFileSync('$(PET_DATA_DIR)/deployment.json', 'utf8')).$$key")"; \
		curl -sS -X POST -H 'content-type: application/json' http://localhost:$(VERIFIER_PORT)/api/verify \
			-d "{\"contract\":\"$$contract\",\"repository\":\"$(CURDIR)/contracts\",\"package\":\"$$package\",\"manifestPath\":\"Cargo.toml\"}"; \
		echo; echo "Status: curl http://localhost:$(VERIFIER_PORT)/api/verifications/$$contract"; \
	done

# The sequencer orders calls to any contract deployed naming its account. It charges no fee of its own here and pays the
# representatives' fees for the staples it publishes, so the pet server gives its account KTA.
sequencer: node_modules
	@mkdir -p -m 700 $(SEQUENCER_DATA_DIR)
	@test -f $(SEQUENCER_DATA_DIR)/seed || (umask 077; node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))' > $(SEQUENCER_DATA_DIR)/seed)
	KEETA_SEED="$$(cat $(SEQUENCER_DATA_DIR)/seed)" $(KEETA_CONTRACT) serve --port $(SEQUENCER_PORT) --fee-per-call 0 --fee-per-gas 0

server: contract node_modules
	PET_DATA_DIR=$(PET_DATA_DIR) PET_SEQUENCER_URL=http://localhost:$(SEQUENCER_PORT) npx tsx server/pet-server.ts

dev: node_modules
	npx vite

smoke: node_modules
	npx tsx server/smoke.ts

do-lint: node_modules
	npx eslint --config eslint.config.mjs .

do-type-check: node_modules
	npx tsc

build: node_modules
	npx vite build

clean:
	rm -rf build .vite

distclean: clean
	rm -rf node_modules contracts/target contract-tests/target

.PHONY: all up help node_modules contract test-contracts verifier verify-contract sequencer server dev smoke do-lint do-type-check build clean distclean
