# Keeta Pet

A virtual pet run by Keeta smart contracts. It shows a dApp calling sBPF contracts through Keeta Wallet, on the Keeta
test network, whose representatives run the contracts and vote on what they did. You adopt a pet, feed it, play with it and train its
skills. It earns experience and levels up, and every pet on the contract is ranked on a scoreboard. Its fullness and
happiness fall with time, and a pet left starving for a day runs away. A pet earns at most 180 experience a day, so it
takes about a year to reach the top level, and a player who checks in once a day keeps up with one who never stops.

Meals come from a shop, a second contract: they cost 1.50 WUSD, a test stablecoin. When you feed your pet, the pet contract pays the shop contract and calls it to buy the
meal, in the same atomic call. The network charges KTA: the representatives' fees for every vote (the sequencer pays
them for contract calls), and deploys by the size of their code.

The dApp is Preact, `@preact/signals`, Tailwind 4 and Vite. It talks to the wallet through `@keetanetwork/wallet-sdk`.
The contracts are Rust, built on `keetanetwork-contract-std`.

For a smaller start, [`contract-counter`](../contract-counter) deploys and calls a contract that only counts.

## The game

**Care.** Fullness and happiness run from 0 to 100. Each falls by 1 every 2,000 seconds, about 43 a day: a full pet is
empty after two and a third days, and a night's sleep costs it about 14. A pet at zero fullness for a day runs away.

| Action | Effect | Experience |
| --- | --- | --- |
| Feed | Buys a meal from the shop (1.50 WUSD): +30 fullness. Feeding a pet above 90 makes it grumpy: -10 happiness. | 10, none when it was already above 90 |
| Play | +25 happiness, -5 fullness. Refused below 10 fullness. | 20 |
| Train | One skill: strength, agility or smarts. See below. | 30 |

**Experience allowance.** A pet earns at most 180 experience a day. Its allowance refills a point every 8 minutes and
holds up to two days (360), so a day away loses nothing; a new pet starts with one day's. Meals and games past the
allowance still feed and cheer the pet but earn nothing, and training waits until the allowance holds a session's 30.

**Levels.** Level `n` needs `25 × n × (n - 1)` experience: 50 for level 2, 150 for level 3, 300 for level 4, up to level
50 (61,250), about 340 days of a full allowance. A pet that levels up gains 20 happiness.

**Skills.** A training session raises one skill by 1, or by 2 when the pet is happy (fullness and happiness both at 70
or more). Each skill is capped at 5 points per level, up to 250 at level 50, so a pet must level up to keep training. A session
costs the pet 8 fullness and 6 happiness, and it needs 20 of each to train. After a session the pet rests for a minute.

**Scoreboard.** The dApp reads every pet from the contract with its `Pets` view and ranks them by level, by any one
skill, by all three skills together, or by age. Ties go to the higher level, then more experience, a higher skill
total and the older pet. It shows the top 25 and how many pets ran away.

The contract enforces every rule. The dApp only shows them: a call that breaks one fails at the pet server's dry run,
with the contract's own message ("your pet is resting; it can train again in 42 seconds"), before the wallet opens.

## What it needs

- Node 24 and Docker.
- Keeta Wallet, the browser extension, on the test network, in Chrome or another Chromium browser.
- A few KTA on the test network, to send to the pet server's operator, which pays for setting the game up.
- For `make test-contracts` only: Rust and the platform tools' `cargo-build-sbf` on the `PATH`.

Everything else comes from npm with `npm install` (the first `make` target does it):
`@keetanetwork/anchor` provides `keeta-contract` (the build image, the sequencer, the verifier and the contracts client),
`@keetanetwork/keetanet-client` the network client, and `@keetanetwork/wallet-sdk` the dApp's link to the wallet. The
contracts take `keetanetwork-contract-std` from [node-rs](https://github.com/KeetaNetwork/node-rs) at a pinned commit
(`contracts/Cargo.toml`), and `contracts/Cargo.lock` pins the rest.

The contracts are built in the anchor SDK's pinned build image (`keeta-contract build --verifiable`), so their source can
be verified against the deployed code. The first build makes the image (about 1.3 GB, for `linux/amd64`, so it runs under
emulation on Apple silicon).

## Run it

All of it, with one command:

```sh
cd keetanet-examples/keeta-pet
make up                          # BUILD=1 to rebuild the contracts; Ctrl-C stops everything
```

`make up` (`up.sh`) builds the contracts if they are missing, then starts the sequencer, the verifier, the pet server
and the dApp, each logging to `~/.local/state/keeta-pet/logs`. On its first start the pet server prints its operator's
address and waits:

```
send at least 3 KTA on the test network to the operator, keeta_...; checking again in 15 seconds
```

Send it test KTA from your wallet. The pet server then sets the game up, the verifier checks both contracts, and
`make up` prints the contracts' addresses and where the game is: https://127.0.0.1:3063. The dApp serves a self-signed
certificate, as Keeta Wallet gives its provider only to https pages: accept it once in the browser.

Or each part by hand:

```sh
make sequencer                   # the contract sequencer on port 3090
make server                      # in another terminal: builds the contracts, then runs the pet server on port 3072
make dev                         # in another terminal: https://127.0.0.1:3063
make verifier                    # optional, in another terminal: a contract verifier on port 3091
make verify-contract             # then: ask it to check the deployed pet and shop contracts against contracts/
```

Every part runs on the test network. `keeta-contract` and the pet server both read `KEETA_TEST_REPS`, a JSON list of
representatives (`[{ "key": "keeta_...", "api": "...", "p2p": "..." }]`), to reach other representatives on the test
network's ID instead. To link addresses in the dApp to an explorer, set `VITE_PET_EXPLORER_URL` to its base address (pages under
`/account/`, `/storage/` and `/token/`).

The sequencer is the anchor SDK's `keeta-contract serve`: it orders calls to any contract deployed naming its account.
It charges no fee of its own here (`--fee-per-call 0 --fee-per-gas 0`) and pays the representatives' fees for each
staple it publishes, so the pet server gives its account KTA.

Everything with a seed lives outside the repository. In `~/.local/state/keeta-pet` (`PET_DATA_DIR`): the pet server's
`accounts.json` (its operator, and WUSD's issuer) and `deployment.json`. In `~/.local/state/keeta-sequencer`
(`SEQUENCER_DATA_DIR`): the sequencer's seed. Once its operator holds 3 KTA, the pet server sets the game up, paying for
all of it from the operator:

1. It sends KTA to WUSD's issuer and to the sequencer, for their fees.
2. The issuer creates WUSD, with 6 decimal places and a default permission of ACCESS (any account may hold it), and
   mints a million to itself.
3. The operator deploys the shop contract naming the sequencer, and opens it: meals at 1.50 WUSD, a thousand in stock
   (it restocks when it runs low).
4. The operator deploys the pet contract and initializes it, naming the shop (which makes the operator its admin).

Pets live on the ledger, so they survive restarts of both servers; a new sequencer account, or a new build of either
contract, means new contracts.

In the dApp, **Get KTA** sends you 0.5 KTA from the operator, for fees, and **Get WUSD** has the issuer send you 25.

## Test it

```sh
make test-contracts              # the contracts' unit tests, then both contracts on the contract engine
make smoke                       # plays the game against a running pet server and sequencer, without a browser
make do-lint do-type-check
```

`contract-tests/` runs the pet and the shop on the contract engine, as a representative does, with an in-memory ledger:
adopting, feeding through the shop, levels, training and its limits, and the view the scoreboard reads. `make smoke`
signs for a throwaway account, plays every action, checks what the contract refuses and what it costs, and checks the
pet reaches the scoreboard.

**Verifying the contracts.** The verifier rebuilds each contract's source in the same pinned image and compares the
program's SHA-256 with the code hash the network recorded at deploy. It then publishes the source (the contract's own
files, with the libraries it builds with listed apart: the contract SDK, and for the pet the shop's interface) and the
contract's interface, for an explorer to show and to decode its calls and state. `make verify-contract` checks this
checkout's `contracts/`, which the verifier accepts only because it runs with `--allow-local-sources`; a published
verification names a repository and commit instead (`keeta-contract verify --repository ... --commit ...`).

## How a call works

```
dApp                        pet server (3072), sequencer (3090)          Keeta Wallet          representatives
 | POST /pet/prepare -----> builds the instruction (the config account,
 |                          the caller's pet account, borsh data), dry
 |                          runs it on a representative -------------------------------------> simulate (read-only)
 |                          and builds the caller's unsigned block:
 |                          SEND 1.50 WUSD -> the call's escrow (to feed),
 |                          SEND fee (KTA) -> sequencer if it charges one,
 |                          CONTRACT_CALL pet, valid for 15 minutes (to
 |                          feed, it lists the shop's account too)
 | checks the instruction is the action asked for, on the caller's own pet
 | keeta_signBlocks ----------------------------------------------------> shows the SENDs and the call
 |                                                                        in full, signs, never publishes
 | POST /pet/seal --------> attaches the signature
 | POST /api/submit ------> the sequencer (Vite proxies /api to it): checks the block,
 |                          publishes it in a staple of its own, paying
 |                          its vote fees --------------------------------------------------------> vote on the call; run
 |                                                                                                 nothing yet
 |                          once it is final: takes the WUSD from the
 |                          escrow, adds CONTRACT_ORDER on the pet's
 |                          chain (and a pin on the shop's, whose state
 |                          the call lists), quotes it (a dry run) ----------------------------> run the call: the pet
 |                                                                                                 pays the shop, calls
 |                                                                                                 its Buy
 |                          then gets votes, and publishes the staple --------------------------> run it, vote on the
 |                                                                                                 outcome, apply it
 | POST /pet/pets --------> every pet as of now: lists the contract's
 |                          state, runs its Pets view read-only ------------------------------> simulate
```

`server/pet-server.ts` serves `/pet/*`, and `server/pet-contract.ts` holds the contracts' wire formats (borsh
instructions and views, account ids); `src/protocol.ts` checks them again in the browser before the wallet signs.
`/api/submit` is the sequencer's (`services/contracts/server.js` in `@keetanetwork/anchor`).

The contract keeps each pet in a state account of its own, `sha256("pet" || owner)`, next to its config account,
`sha256("config")`. A call lists both, and only the caller's pet is writable, so the engine itself stops one player's
call from touching another's pet. The scoreboard is a read-only view over every pet account, so ranking costs nothing.

## Things to know

- **One approval per action.** The block the player signs carries the call itself, after the SEND that pays for the
  meal. The signature is the call's only authorization, and it covers exactly that call: changing anything breaks it.
  The block extends the player's chain, so it runs once; sent again, the sequencer refuses it.
- **Representatives run the contract.** The sequencer only orders calls, on the contract's chain. It cannot change
  what a call does, holds no keys to the contract and no funds. Every representative runs the call and votes on the
  outcome; the staple needs a quorum of votes that agree.
- **Time comes from the call.** Decay, the training rest and running away all use the call's timestamp, so a pet's
  stored state changes only when its owner calls the contract; the view computes the decay up to now.
- **The head can move.** The block is built on the player's current head. If the account publishes anything between
  preparing and submitting, the call is refused and the player tries again.
- **A call the contract refuses still lands.** Once a block reaches the sequencer, a call its contract refuses lands
  anyway, as a failed call: it changes nothing, and the meal money goes back. The pet server's dry run stops a call that
  would fail before the wallet signs it.
- **The network charges for votes.** Each representative charges a fee for its vote on a staple. The sequencer pays
  them for each staple it publishes, and your wallet pays them for its own transfers (it shows the fee before you
  approve). Deploying costs by the size of the code, as every representative keeps it: the pet's 66 KB and the shop's
  36 KB, paid by the operator.
- **Contracts call each other.** The pet depends on the shop's crate with its `no-entrypoint` feature to use its
  instructions, and calls it with `invoke`, passing on the shop's account from its own call. It pays first, with a
  SEND of the meal's WUSD; the shop counts the payment by its balance and sells. If the shop refuses (the wrong token or
  amount, no stock), the pet's whole call fails, and the player's WUSD goes back. The sequencer adds an ordering on the
  shop's chain too, as the ledger requires for a call that lists another contract's state.
