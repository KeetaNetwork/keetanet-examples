# The seeds of the account that deploys and calls the counter and of the sequencer, and the deployment: outside the
# repository.
COUNTER_DATA_DIR ?= $(HOME)/.local/state/keeta-counter
SEQUENCER_PORT ?= 3090
SEQUENCER_URL ?= http://localhost:$(SEQUENCER_PORT)
DEPLOYMENT := $(COUNTER_DATA_DIR)/contract
PROGRAM := $(CURDIR)/contracts/target/verifiable/keeta_counter.so
SEED := $(COUNTER_DATA_DIR)/seed
SEQUENCER_SEED := $(COUNTER_DATA_DIR)/sequencer-seed

# keeta-contract, from @keetanetwork/anchor. Every command runs on the test network; KEETA_TEST_REPS, in the environment,
# points it at other representatives on the test network's ID.
KEETA_CONTRACT ?= npx keeta-contract
# keeta-contract, signing with this example's account (which needs test KTA for fees) and sending calls to the sequencer.
AS_ACCOUNT = KEETA_SEED="$$(cat $(SEED))" KEETA_SEQUENCER_URL=$(SEQUENCER_URL) $(KEETA_CONTRACT)
# The account a seed file holds.
ADDRESS = node -e 'console.log(require("@keetanetwork/keetanet-client").lib.Account.fromSeed(require("node:fs").readFileSync(process.argv[1], "utf8").trim(), 0).publicKeyString.get())'
CONTRACT = $(shell cat $(DEPLOYMENT) 2>/dev/null)
DEPLOYED = @test -f $(DEPLOYMENT) || (echo "Deploy the counter first: make deploy" >&2; exit 1)
# The counter account's id: sha256("counter"), as the contract's state_id names it.
COUNTER_ID := $(shell node -p 'require("crypto").createHash("sha256").update("counter").digest("hex")')
# The instructions, borsh-encoded: Increment is variant 0, Get variant 1.
INCREMENT = {"contract":"$(CONTRACT)","accounts":[{"owner":"$(CONTRACT)","id":"$(COUNTER_ID)","writable":true}],"data":"AA=="}
# The count, from the base64 borsh u64 a call returns or the counter account holds.
DECODE := node -e 'let s = ""; process.stdin.on("data", d => s += d).on("end", () => { const out = JSON.parse(s); const data = out.returnData ?? out.data; console.log(data ? Buffer.from(data, "base64").readBigUInt64LE().toString() : "0"); })'
NEW_SEED := node -e 'process.stdout.write(require("crypto").randomBytes(32).toString("hex"))'

all: contract

help:
	@echo "Usage: make [target]"
	@echo ""
	@echo "Targets:"
	@echo "  contract              - Builds the counter in the pinned build image (Docker)"
	@echo "  test                  - Runs the counter on the contract engine (needs the platform tools' cargo-build-sbf)"
	@echo "  accounts              - Makes this example's account and the sequencer's, and prints them, to send test KTA to"
	@echo "  sequencer             - Runs a contract sequencer on the test network"
	@echo "  deploy                - Deploys the counter, naming the sequencer"
	@echo "  increment             - Adds one, and prints the new count"
	@echo "  count                 - Prints the count, from the counter's state account"
	@echo "  info                  - Prints the deployed contract's code hash, sequencer and admin"
	@echo "  clean                 - Removes build artifacts"

node_modules/.done: package.json
	npm install
	@touch node_modules/.done

node_modules: node_modules/.done
	@touch node_modules

# Built in the anchor SDK's pinned build image, so anyone building the same source gets the same program and can
# check it against the deployed contract's code hash.
contract: node_modules
	$(KEETA_CONTRACT) build --verifiable --source $(CURDIR)/contracts --manifest-path Cargo.toml \
		--package keeta-counter --out-dir $(CURDIR)/contracts/target/verifiable

test:
	cd contract-tests && cargo test

# Both pay fees in KTA: this example's account for its deploy and its calls, and the sequencer for the representatives'
# votes on each staple it publishes.
accounts: node_modules
	@mkdir -p -m 700 $(COUNTER_DATA_DIR)
	@test -f $(SEED) || (umask 077; $(NEW_SEED) > $(SEED))
	@test -f $(SEQUENCER_SEED) || (umask 077; $(NEW_SEED) > $(SEQUENCER_SEED))
	@echo "Send test KTA to both (a few KTA for this account, 1 KTA for the sequencer):"
	@echo "  this example   $$($(ADDRESS) $(SEED))"
	@echo "  the sequencer  $$($(ADDRESS) $(SEQUENCER_SEED))"

# The sequencer orders calls to any contract deployed naming its account.
sequencer: accounts
	KEETA_SEED="$$(cat $(SEQUENCER_SEED))" $(KEETA_CONTRACT) serve --port $(SEQUENCER_PORT) --fee-per-call 0 --fee-per-gas 0

deploy: accounts
	@test -f $(PROGRAM) || (echo "Build the counter first: make contract" >&2; exit 1)
	@$(AS_ACCOUNT) deploy $(PROGRAM) > $(COUNTER_DATA_DIR)/deploy.json
	@node -p 'JSON.parse(require("fs").readFileSync("$(COUNTER_DATA_DIR)/deploy.json", "utf8")).contract' > $(DEPLOYMENT)
	@echo "Deployed the counter: $$(cat $(DEPLOYMENT))"

increment:
	$(DEPLOYED)
	@$(AS_ACCOUNT) call '$(INCREMENT)' | $(DECODE)

count:
	$(DEPLOYED)
	@$(AS_ACCOUNT) account $(CONTRACT) $(COUNTER_ID) | $(DECODE)

info:
	$(DEPLOYED)
	@$(AS_ACCOUNT) info $(CONTRACT)

clean:
	rm -rf contracts/target contract-tests/target

distclean: clean
	rm -rf node_modules

.PHONY: all help node_modules contract test accounts sequencer deploy increment count info clean distclean
