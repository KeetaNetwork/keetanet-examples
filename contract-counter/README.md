# Contract Counter

The smallest Keeta smart contract worth deploying: a counter that anyone can add one to. It shows the whole path of a
contract, from Rust source to a call on a network: build it reproducibly, test it on the contract engine, deploy it
naming a sequencer, call it, and read its state.

For a dApp with a wallet, contracts that call each other and a token, see [`keeta-pet`](../keeta-pet).

## The contract

[`contracts/keeta-counter/src/lib.rs`](contracts/keeta-counter/src/lib.rs) is the whole contract:

```rust
pub enum Instruction {
	Increment,
	Get,
}

pub fn counter_id() -> StateId {
	state_id(&[b"counter"])
}

entrypoint!(process);

fn process(ctx: &mut Context) -> ContractResult {
	ctx.no_funds()?;
	let instruction = Instruction::try_from_slice(ctx.data)?;
	let counter = ctx.own_account(0, &counter_id())?;
	let count = counter.load::<u64>()?.unwrap_or_default();
	let count = match instruction {
		Instruction::Increment => {
			let next = count + 1;
			counter.store(&next)?;
			attribute("count", next);
			next
		}
		Instruction::Get => count,
	};
	set_return_data(&borsh::to_vec(&count)?);
	Ok(())
}
```

- **State lives in accounts the contract owns.** The count is a borsh `u64` in one state account, whose id is
  `sha256("counter")`. A call lists every account it touches, and says which it may write: `own_account(0, ...)`
  checks that the first one listed is that account, owned by this contract.
- **Instructions are borsh.** `Increment` is the single byte `0x00`, `Get` is `0x01`.
- **A call returns data and records attributes.** Both instructions return the count. `Increment` also records it as
  the `count` attribute, which an explorer shows with the call.
- **It refuses funds.** `no_funds()` fails a call that sends the contract tokens, so nothing gets stuck in it.
- **Its interface is published.** `contract_interface()`, built off-chain only, describes the instruction, the state
  account and the return data, for explorers and other tools to decode them.

`keetanetwork-contract-std` comes from [node-rs](https://github.com/KeetaNetwork/node-rs) at a pinned commit
(`contracts/Cargo.toml`), and `contracts/Cargo.lock` pins everything else, so every build of this source is the same
program.

## What it needs

Node 24 and Docker, a few KTA on the Keeta test network, and for `make test` only, Rust and the platform tools'
`cargo-build-sbf` on the `PATH`. `keeta-contract` comes from `@keetanetwork/anchor` on npm, which the first `make` target
installs with `npm install`.

## Build and test it

```sh
cd keetanet-examples/contract-counter
make contract                    # contracts/target/verifiable/keeta_counter.so, in the pinned build image (Docker)
make test                        # runs the counter on the contract engine
```

`make contract` builds in the anchor SDK's pinned build image (`keeta-contract build --verifiable`): anyone who builds
the same source gets the same program, byte for byte, and can check it against the code hash a deployed contract
records. The first build makes the image (about 1.3 GB, for `linux/amd64`, so it runs under emulation on Apple
silicon).

`make test` runs [`contract-tests/tests/counter.rs`](contract-tests/tests/counter.rs): the engine runs the program as a
representative does, on an in-memory ledger. The tests add one from different callers, check the attribute each
increment records, and check what the contract refuses: a counter listed read-only, and a call that sends funds.

## Run it

The counter runs on the test network. Its deploy and calls are signed by an account of this example's own, and a
sequencer of its own orders the calls; both pay fees in KTA:

```sh
make accounts                    # makes both accounts and prints their addresses: send them test KTA
make sequencer                   # the contract sequencer on port 3090
make deploy                      # in another terminal
make increment                   # prints 1
make increment                   # prints 2
make count                       # prints 2
make info                        # the code hash, the sequencer and the admin
```

`make accounts` asks for a few KTA for this example's account, which pays for the deploy and the calls, and 1 KTA for
the sequencer, which pays the representatives' fees for each staple it publishes. It charges no fee of its own here
(`--fee-per-call 0 --fee-per-gas 0`); it is the anchor SDK's `keeta-contract serve`.

`make deploy` deploys the program naming the sequencer, with no admin, so nobody can upgrade it. Deploying costs by the
size of the code, as every representative keeps it.

`make increment` sends a call through the sequencer: it orders the call on the contract's chain, the representatives
run it and vote on the outcome, and the call returns the new count. `make count` reads the counter's state account
directly, without a call. Every target is a `keeta-contract` command; run `make -n increment` to see it, or call
`keeta-contract` yourself with an instruction such as:

```json
{
	"contract": "keeta_...",
	"accounts": [{ "owner": "keeta_...", "id": "<sha256 of \"counter\", hex>", "writable": true }],
	"data": "AA=="
}
```

Everything with a seed lives outside the repository, in `~/.local/state/keeta-counter` (`COUNTER_DATA_DIR`): both
accounts' seeds and the deployment. To send calls to a sequencer that is already running, such as keeta-pet's, set
`SEQUENCER_URL`, and deploy again: a contract names its sequencer when it is deployed. `keeta-contract` reads
`KEETA_TEST_REPS`, a JSON list of representatives, to reach other representatives on the test network's ID.
