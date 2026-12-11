#!/usr/bin/env bash
# Runs everything needed to try the game on the test network (make up), each service logging to $PET_DATA_DIR/logs:
#
#   the sequencer          orders contract calls: the anchor SDK's keeta-contract serve         (3090)
#   the verifier           checks deployed contracts against their source                       (3091)
#   the pet server         sets up WUSD, the shop and the pet contracts; hands out KTA and WUSD (3072)
#   the dApp               the game, over https                                                 (3063)
#
# It builds the contracts in the pinned build image (Docker) when they have not been built yet (or BUILD=1). On its first
# start the pet server waits for test KTA sent to its operator, which pays for everything else. Ctrl-C stops everything.
set -euo pipefail
cd "$(dirname "$0")"

DATA="${PET_DATA_DIR:-$HOME/.local/state/keeta-pet}"
LOGS="$DATA/logs"
PROGRAMS="contracts/target/verifiable"
mkdir -p "$LOGS"

# Each service in a process group of its own, so stopping it stops what it started (make, npm, node).
set -m
groups=()
stop() {
	trap - INT TERM EXIT
	echo
	echo "Stopping everything..."
	# Empty when a build fails before anything starts, which bash 3.2 (macOS) calls unbound under set -u.
	for group in ${groups[@]+"${groups[@]}"}; do
		kill -TERM -- "-$group" 2>/dev/null || true
	done
	wait 2>/dev/null || true
}
trap stop INT TERM EXIT

start() {
	local name="$1"
	shift
	echo "  starting $name (log: $LOGS/$name.log)"
	"$@" >"$LOGS/$name.log" 2>&1 &
	groups+=("$!")
}

# Wait for `name` (the service started last) to answer at `url`; give up if it exits, or after `seconds` (0: never).
# Each line of its log that asks for something (KTA for the operator) is shown once.
wait_for() {
	local name="$1" url="$2" seconds="${3:-180}" group="${groups[${#groups[@]}-1]}" shown=""
	for ((second = 0; seconds == 0 || second < seconds; second++)); do
		if curl -sk -o /dev/null "$url"; then
			return 0
		fi
		if ! kill -0 "$group" 2>/dev/null; then
			echo "$name stopped; the end of $LOGS/$name.log:" >&2
			tail -20 "$LOGS/$name.log" >&2
			exit 1
		fi
		ask="$(grep -m 1 'send at least' "$LOGS/$name.log" || true)"
		if [ -n "$ask" ] && [ -z "$shown" ]; then
			echo "    $ask"
			shown=1
		fi
		sleep 1
	done
	echo "$name did not start in ${seconds}s; the end of $LOGS/$name.log:" >&2
	tail -20 "$LOGS/$name.log" >&2
	exit 1
}

if [ "${BUILD:-}" = 1 ] || [ ! -f "$PROGRAMS/keeta_pet.so" ] || [ ! -f "$PROGRAMS/keeta_pet_shop.so" ]; then
	echo "Building the contracts in the pinned build image (Docker; the first time takes a while, log: $LOGS/build.log)"
	make --no-print-directory contract >"$LOGS/build.log" 2>&1 || { tail -30 "$LOGS/build.log"; exit 1; }
fi

echo "Starting..."
start sequencer make --no-print-directory sequencer
wait_for sequencer http://localhost:3090/serviceMetadata
start verifier make --no-print-directory verifier
wait_for verifier http://localhost:3091/api/verifications/none
start server env PET_DATA_DIR="$DATA" PET_SEQUENCER_URL=http://localhost:3090 npx tsx server/pet-server.ts
wait_for server http://localhost:3072/pet/info 0
start dapp npx vite
wait_for dapp https://127.0.0.1:3063/

# The verifier checks the deployed contracts against contracts/.
make --no-print-directory verify-contract >"$LOGS/verify.log" 2>&1 || true

deployment="$DATA/deployment.json"
field() {
	node -p "JSON.parse(require('fs').readFileSync('$deployment', 'utf8')).$1"
}
cat <<EOF

Everything is running:

  the game       https://127.0.0.1:3063 (a self-signed certificate: accept it once)

  pet contract   $(field contract)
  shop contract  $(field shop)
  WUSD           $(field wusd)

In the game: connect Keeta Wallet (on the test network), "Get KTA" for fees and "Get WUSD" for meals (its issuer grants
your account ACCESS first: WUSD is permissioned), adopt a pet, feed it, play and train it, and climb the scoreboard.
The sequencer pays the representatives' fees for contract calls; your wallet pays them in KTA for its own transfers.
Logs: $LOGS

Ctrl-C stops everything.
EOF
wait
