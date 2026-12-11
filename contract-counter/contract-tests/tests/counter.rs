//! The counter, built with the platform tools and run by the contract engine
//! the way a representative runs each `CONTRACT_CALL`.

use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;

use keeta_counter::{counter_id, Instruction as CounterIx};
use keetanetwork_account::KeyPairType;
use keetanetwork_block::testing::{generate_ed25519_ref, generate_identifier_ref};
use keetanetwork_contract_engine::{
	AccountMeta, Engine, EngineConfig, EngineError, Fund, Instruction, LedgerCall, LedgerOutcome, MemoryHost,
};

/// `cargo-build-sbf`: `$CARGO_BUILD_SBF`, on the `PATH`, or where Anza's
/// installer puts it.
fn build_sbf() -> PathBuf {
	if let Ok(path) = std::env::var("CARGO_BUILD_SBF") {
		return path.into();
	}
	if Command::new("cargo-build-sbf")
		.arg("--version")
		.output()
		.is_ok_and(|output| output.status.success())
	{
		return "cargo-build-sbf".into();
	}
	let home = std::env::var("HOME").expect("HOME is set");
	PathBuf::from(home).join(".local/share/solana/install/active_release/bin/cargo-build-sbf")
}

/// The compiled counter, built for the test.
fn elf() -> Vec<u8> {
	let contracts = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../contracts");
	let mut command = Command::new(build_sbf());
	command
		.current_dir(&contracts)
		.args(["--arch", "v3", "--manifest-path", "keeta-counter/Cargo.toml", "--", "--locked"]);
	// What cargo sets for this test would steer the contract's build.
	for variable in ["CARGO", "CARGO_TARGET_DIR", "CARGO_BUILD_TARGET", "CARGO_ENCODED_RUSTFLAGS", "RUSTFLAGS", "RUSTC", "RUSTC_WRAPPER", "RUSTDOC", "RUSTUP_TOOLCHAIN"] {
		command.env_remove(variable);
	}
	let status = command
		.status()
		.expect("running cargo-build-sbf (install Anza's toolchain, or set CARGO_BUILD_SBF)");
	assert!(status.success(), "building the counter failed");
	std::fs::read(contracts.join("target/deploy/keeta_counter.so")).expect("the counter's program")
}

struct World {
	engine: Engine,
	host: Arc<MemoryHost>,
	counter: String,
	time_millis: i64,
}

impl World {
	/// The counter, deployed as the ledger does for a `CONTRACT_DEPLOY`.
	fn new() -> Self {
		let engine = Engine::new(EngineConfig::default()).expect("engine");
		let host = Arc::new(MemoryHost::new());
		let code = elf();
		engine.store_code(&code).expect("the engine accepts the code");
		let counter = generate_identifier_ref(150, KeyPairType::STORAGE, 0).to_string();
		host.deploy(&counter, code);
		// 2026-01-01T00:00:00Z
		Self { engine, host, counter, time_millis: 1_767_225_600_000 }
	}

	fn instruction(&self, instruction: &CounterIx, writable: bool) -> Instruction {
		let account = if writable {
			AccountMeta::writable(&self.counter, counter_id())
		} else {
			AccountMeta::readonly(&self.counter, counter_id())
		};
		Instruction::new(&self.counter, vec![account], borsh::to_vec(instruction).expect("borsh"))
	}

	/// Run a call from `caller` and apply its outcome, as the ledger does once
	/// the call's block is accepted.
	fn call(&mut self, caller: &str, instruction: &Instruction, funds: Vec<Fund>) -> Result<LedgerOutcome, EngineError> {
		self.time_millis += 1_000;
		let call = LedgerCall {
			caller: caller.to_string(),
			instruction: instruction.clone(),
			funds,
			gas_limit: 1_400_000,
			time_millis: self.time_millis,
		};
		let outcome = self.engine.run_ledger_call(self.host.clone(), &call)?;
		self.host
			.apply(&call, &outcome)
			.expect("the ledger applies the outcome");
		Ok(outcome)
	}

	fn increment(&mut self, caller: &str) -> u64 {
		let instruction = self.instruction(&CounterIx::Increment, true);
		count(&self.call(caller, &instruction, Vec::new()).expect("increment"))
	}

	fn get(&mut self) -> u64 {
		let instruction = self.instruction(&CounterIx::Get, false);
		count(&self.call(&generate_ed25519_ref(9).to_string(), &instruction, Vec::new()).expect("get"))
	}
}

fn count(outcome: &LedgerOutcome) -> u64 {
	borsh::from_slice(outcome.data.as_deref().unwrap_or_default()).expect("a borsh u64")
}

#[test]
fn anyone_can_add_one() {
	let mut world = World::new();
	let (alice, bob) = (generate_ed25519_ref(1).to_string(), generate_ed25519_ref(2).to_string());
	assert_eq!(world.get(), 0);
	assert_eq!(world.increment(&alice), 1);
	assert_eq!(world.increment(&bob), 2);
	assert_eq!(world.increment(&alice), 3);
	assert_eq!(world.get(), 3);
}

#[test]
fn each_increment_records_the_new_count() {
	let mut world = World::new();
	let alice = generate_ed25519_ref(1).to_string();
	let incremented = world.increment(&alice);
	assert_eq!(incremented, 1);
	let instruction = world.instruction(&CounterIx::Increment, true);
	let outcome = world.call(&alice, &instruction, Vec::new()).expect("increment");
	assert_eq!(outcome.attribute("count"), Some("2"));
}

#[test]
fn adding_needs_the_counter_writable_and_no_funds() {
	let mut world = World::new();
	let alice = generate_ed25519_ref(1).to_string();
	let readonly = world.instruction(&CounterIx::Increment, false);
	assert!(world.call(&alice, &readonly, Vec::new()).is_err(), "incremented a read-only counter");
	let token = generate_identifier_ref(90, KeyPairType::TOKEN, 0).to_string();
	world.host.credit(&alice, &token, 10u32);
	let writable = world.instruction(&CounterIx::Increment, true);
	assert!(world.call(&alice, &writable, vec![Fund::new(token, 1u32)]).is_err(), "took funds");
	assert_eq!(world.get(), 0);
}
