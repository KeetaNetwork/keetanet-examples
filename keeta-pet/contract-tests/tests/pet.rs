//! The pet and its shop, built with the platform tools and run by the
//! contract engine the way a representative runs each `CONTRACT_CALL`. Every
//! successful call is applied through [`MemoryHost::apply`], as the ledger
//! applies an accepted call.

use std::path::PathBuf;
use std::process::Command;
use std::sync::{Arc, OnceLock};

use borsh::{BorshDeserialize, BorshSerialize};
use keeta_pet::{Instruction as PetIx, Mood, PetView, Skill};
use keeta_pet_shop::{Instruction as ShopIx, Shop};
use keetanetwork_account::KeyPairType;
use keetanetwork_block::testing::{generate_ed25519_ref, generate_identifier_ref};
use keetanetwork_contract_engine::{
	to_address, AccountMeta, Address, Effect, Engine, EngineConfig, EngineError, Fund, Instruction, LedgerCall,
	LedgerOutcome, MemoryHost,
};
use num_bigint::BigUint;

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

fn contracts_dir() -> PathBuf {
	PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../contracts")
}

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

/// The compiled contract `name`, building both the first time any test asks
/// for one.
fn elf(name: &str) -> Vec<u8> {
	static BUILT: OnceLock<()> = OnceLock::new();
	BUILT.get_or_init(|| {
		// Each contract with its own manifest: built together, the pet's
		// dependency on the shop with `no-entrypoint` would leave the shop's
		// own program without its entrypoint (Cargo unifies features).
		for contract in ["keeta-pet-shop", "keeta-pet"] {
			let mut command = Command::new(build_sbf());
			command.current_dir(contracts_dir()).args([
				"--arch",
				"v3",
				"--manifest-path",
				&format!("{contract}/Cargo.toml"),
				"--",
				"--locked",
			]);
			// What cargo sets for this test would steer the contracts' build.
			for variable in [
				"CARGO",
				"CARGO_TARGET_DIR",
				"CARGO_BUILD_TARGET",
				"CARGO_ENCODED_RUSTFLAGS",
				"RUSTFLAGS",
				"RUSTC",
				"RUSTC_WRAPPER",
				"RUSTDOC",
				"RUSTUP_TOOLCHAIN",
			] {
				command.env_remove(variable);
			}
			let status = command
				.status()
				.expect("running cargo-build-sbf (install Anza's toolchain, or set CARGO_BUILD_SBF)");
			assert!(status.success(), "building {contract} failed");
		}
	});
	let path = contracts_dir()
		.join("target/deploy")
		.join(format!("{}.so", name.replace('-', "_")));
	std::fs::read(&path).unwrap_or_else(|error| panic!("reading {}: {error}", path.display()))
}

fn account(seed: u8) -> String {
	generate_ed25519_ref(seed).to_string()
}

/// A native Keeta token that exists from genesis.
fn native_token() -> String {
	generate_identifier_ref(90, KeyPairType::TOKEN, 0).to_string()
}

/// A second native token, standing in for WUSD: what meals are paid in.
fn wusd() -> String {
	generate_identifier_ref(91, KeyPairType::TOKEN, 0).to_string()
}

fn addr(account: &str) -> Address {
	to_address(account).expect("contract address form")
}

fn big(value: u128) -> BigUint {
	BigUint::from(value)
}

fn data<T: BorshSerialize>(value: &T) -> Vec<u8> {
	borsh::to_vec(value).expect("borsh")
}

/// Gas for every call: the per-transaction maximum.
const GAS_LIMIT: u64 = 1_400_000;

/// A call from `caller`, with the funds its block sends the contract.
struct Call {
	caller: String,
	funds: Vec<Fund>,
}

impl Call {
	fn with_funds(mut self, funds: impl IntoIterator<Item = Fund>) -> Self {
		self.funds.extend(funds);
		self
	}
}

struct World {
	engine: Engine,
	host: Arc<MemoryHost>,
	time_millis: i64,
	alice: String,
	bob: String,
	/// Contracts deployed so far
	deployed: u32,
}

impl World {
	fn new() -> Self {
		Self {
			engine: Engine::new(EngineConfig::default()).expect("engine"),
			host: Arc::new(MemoryHost::new()),
			// 2026-01-01T00:00:00Z
			time_millis: 1_767_225_600_000,
			alice: account(1),
			bob: account(2),
			deployed: 0,
		}
	}

	/// Advance the clock a second and start a call from `caller`.
	fn call(&mut self, caller: &str) -> Call {
		self.advance(1_000);
		Call { caller: caller.to_string(), funds: Vec::new() }
	}

	fn advance(&mut self, millis: i64) {
		self.time_millis += millis;
	}

	/// Check `name`'s code and deploy it at a new address, as the ledger does
	/// for a `CONTRACT_DEPLOY`.
	fn deploy(&mut self, name: &str) -> String {
		let elf = elf(name);
		self.engine.store_code(&elf).expect("store code");
		let address = generate_identifier_ref(150, KeyPairType::STORAGE, self.deployed).to_string();
		self.deployed += 1;
		self.host.deploy(&address, elf);
		address
	}

	fn ledger_call(&self, call: &Call, instruction: &Instruction) -> LedgerCall {
		LedgerCall {
			caller: call.caller.clone(),
			instruction: instruction.clone(),
			funds: call.funds.clone(),
			gas_limit: GAS_LIMIT,
			time_millis: self.time_millis,
		}
	}

	/// Run a call and apply its outcome, as the ledger does once the call's
	/// block is accepted.
	fn execute(&self, call: &Call, instruction: &Instruction) -> Result<LedgerOutcome, EngineError> {
		let call = self.ledger_call(call, instruction);
		let outcome = self.engine.run_ledger_call(self.host.clone(), &call)?;
		self.host
			.apply(&call, &outcome)
			.expect("the ledger applies the outcome");
		Ok(outcome)
	}

	/// What an instruction returns, as alice, without applying anything.
	fn view<T: BorshDeserialize>(&self, instruction: &Instruction) -> T {
		let call = Call { caller: self.alice.clone(), funds: Vec::new() };
		let outcome = self
			.engine
			.run_ledger_call(self.host.clone(), &self.ledger_call(&call, instruction))
			.expect("view");
		borsh::from_slice(outcome.data.as_deref().unwrap_or_default()).expect("view data")
	}

	fn balance(&self, account: &str, token: &str) -> BigUint {
		self.host.balance_of(account, token)
	}
}

fn contract_error(result: Result<impl std::fmt::Debug, EngineError>) -> String {
	match result {
		Err(EngineError::Contract { message }) => message,
		other => panic!("expected a contract error, got {other:?}"),
	}
}

fn ledger_error(result: Result<impl std::fmt::Debug, EngineError>) -> String {
	match result {
		Err(EngineError::Ledger { message }) => message,
		other => panic!("expected a ledger error, got {other:?}"),
	}
}

// ---------------------------------------------------------------------------
// The pet
// ---------------------------------------------------------------------------

/// A pet, and the shop it buys food from (meals at 10 WUSD, `stock` of them),
/// both run by alice; alice and bob hold KTA and WUSD.
fn pet_world(stock: u64) -> (World, String, String) {
	let mut world = World::new();
	let shop = world.deploy("keeta-pet-shop");
	let pet = world.deploy("keeta-pet");
	let alice = world.alice.clone();
	let call = world.call(&alice);
	let open = ShopIx::Init { token: addr(&wusd()), price: 10, stock };
	world
		.execute(
			&call,
			&Instruction::new(&shop, vec![AccountMeta::writable(&shop, keeta_pet_shop::shop_id())], data(&open)),
		)
		.expect("open the shop");
	let call = world.call(&alice);
	let init = PetIx::Init { shop: addr(&shop) };
	world
		.execute(&call, &Instruction::new(&pet, vec![AccountMeta::writable(&pet, keeta_pet::config_id())], data(&init)))
		.expect("init");
	for who in [world.alice.clone(), world.bob.clone()] {
		world.host.credit(&who, &native_token(), 1_000u32);
		world.host.credit(&who, &wusd(), 10_000u32);
	}
	(world, pet, shop)
}

/// The accounts a pet instruction from `owner` needs.
fn pet_accounts(pet: &str, owner: &str) -> Vec<AccountMeta> {
	vec![
		AccountMeta::readonly(pet, keeta_pet::config_id()),
		AccountMeta::writable(pet, keeta_pet::pet_id(&addr(owner))),
	]
}

fn pet_ix(pet: &str, owner: &str, instruction: &PetIx) -> Instruction {
	Instruction::new(pet, pet_accounts(pet, owner), data(instruction))
}

/// Feeding `owner`'s pet: its accounts, and the shop's third, for the pet to pass on.
fn feed_ix(pet: &str, shop: &str, owner: &str) -> Instruction {
	let mut accounts = pet_accounts(pet, owner);
	accounts.push(AccountMeta::writable(shop, keeta_pet_shop::shop_id()));
	Instruction::new(pet, accounts, data(&PetIx::Feed))
}

fn shop_state(world: &World, shop: &str) -> Shop {
	world.view(&Instruction::new(
		shop,
		vec![AccountMeta::readonly(shop, keeta_pet_shop::shop_id())],
		data(&ShopIx::Info),
	))
}

fn pets(world: &World, pet: &str, owners: &[&str]) -> Vec<PetView> {
	let mut accounts = vec![AccountMeta::readonly(pet, keeta_pet::config_id())];
	accounts.extend(
		owners
			.iter()
			.map(|owner| AccountMeta::readonly(pet, keeta_pet::pet_id(&addr(owner)))),
	);
	world.view(&Instruction::new(pet, accounts, data(&PetIx::Pets)))
}

fn pet_of(world: &World, pet: &str, owner: &str) -> PetView {
	let [view] = pets(world, pet, &[owner]).try_into().unwrap();
	view
}

fn adopt(world: &mut World, pet: &str, owner: &str, name: &str) {
	let call = world.call(owner);
	world
		.execute(&call, &pet_ix(pet, owner, &PetIx::Adopt { name: name.into() }))
		.expect("adopt");
}

fn feed(world: &mut World, pet: &str, shop: &str, owner: &str) -> LedgerOutcome {
	let call = world.call(owner).with_funds([Fund::new(wusd(), 10u32)]);
	world
		.execute(&call, &feed_ix(pet, shop, owner))
		.expect("feed")
}

fn play(world: &mut World, pet: &str, owner: &str) -> LedgerOutcome {
	let call = world.call(owner);
	world
		.execute(&call, &pet_ix(pet, owner, &PetIx::Play))
		.expect("play")
}

fn train(world: &mut World, pet: &str, owner: &str, skill: Skill) -> Result<LedgerOutcome, EngineError> {
	let call = world.call(owner);
	world.execute(&call, &pet_ix(pet, owner, &PetIx::Train { skill }))
}

/// Wait until the pet may train, keeping it happy: what the care earns comes
/// out of the allowance, so this may take more than one rest.
fn get_ready(world: &mut World, pet: &str, shop: &str, owner: &str) {
	loop {
		cheer_up(world, pet, shop, owner);
		let ready_at = pet_of(world, pet, owner).train_ready_at;
		let now = world.time_millis as u64 / 1000;
		if ready_at <= now {
			return;
		}
		world.advance(((ready_at - now) * 1000) as i64);
	}
}

/// Feed and play until the pet is happy, with both stats at 75% or more.
fn cheer_up(world: &mut World, pet: &str, shop: &str, owner: &str) {
	loop {
		let view = pet_of(world, pet, owner);
		if view.fullness < 75_000 {
			feed(world, pet, shop, owner);
		} else if view.happiness < 75_000 {
			play(world, pet, owner);
		} else {
			assert_eq!(view.mood, Mood::Happy);
			return;
		}
	}
}

#[test]
fn a_pet_lives_in_its_owners_account() {
	let (mut world, pet, _shop) = pet_world(5);
	let (alice, bob) = (world.alice.clone(), world.bob.clone());

	let call = world.call(&bob);
	let adopted = world
		.execute(&call, &pet_ix(&pet, &bob, &PetIx::Adopt { name: "Pixel".into() }))
		.expect("adopt");
	assert_eq!(adopted.events[0].contract, pet);
	assert_eq!(adopted.attribute("name"), Some("Pixel"));

	// The pet is bob's account in the contract's state, readable by anyone. It starts at level 1, untrained.
	let view = pet_of(&world, &pet, &bob);
	assert_eq!((view.name.as_str(), view.fullness, view.mood), ("Pixel", 50_000, Mood::Content));
	assert_eq!(view.owner, addr(&bob));
	assert_eq!((view.level, view.xp, view.next_level_xp, view.skill_cap), (1, 0, 50, 5));
	assert_eq!(view.skills, keeta_pet::Skills::default());

	// Time passes: the call's time drives decay. Fourteen hours later the pet is
	// hungry.
	world.advance(14 * 60 * 60 * 1000);
	let view = pet_of(&world, &pet, &bob);
	assert_eq!(view.mood, Mood::Hungry);
	assert_eq!(view.fullness, 50_000 - 14 * 60 * 60 / keeta_pet::DECAY_SECONDS);

	// Bob can only reach his own pet: alice's account is not his to write.
	let call = world.call(&bob);
	let wrong = Instruction::new(&pet, pet_accounts(&pet, &alice), data(&PetIx::Play));
	let message = contract_error(world.execute(&call, &wrong));
	assert!(message.contains("not the one this instruction needs"), "{message}");
	let call = world.call(&bob);
	let wrong = Instruction::new(&pet, pet_accounts(&pet, &alice), data(&PetIx::Train { skill: Skill::Smarts }));
	let message = contract_error(world.execute(&call, &wrong));
	assert!(message.contains("not the one this instruction needs"), "{message}");
}

#[test]
fn a_pet_buys_its_meals_from_the_shop() {
	let (mut world, pet, shop) = pet_world(5);
	let (alice, bob) = (world.alice.clone(), world.bob.clone());
	adopt(&mut world, &pet, &bob, "Pixel");

	// Feeding needs the meal's price attached, in the shop's token: the shop refuses anything else, and its refusal
	// fails the pet's call.
	let call = world.call(&bob);
	let message = contract_error(world.execute(&call, &feed_ix(&pet, &shop, &bob)));
	assert!(message.contains("attach the meal's price"), "{message}");
	let call = world.call(&bob).with_funds([Fund::new(wusd(), 9u32)]);
	let message = contract_error(world.execute(&call, &feed_ix(&pet, &shop, &bob)));
	assert_eq!(message, "pay the shop 10 of its token first (it has 9)");
	let call = world
		.call(&bob)
		.with_funds([Fund::new(native_token(), 10u32)]);
	let message = contract_error(world.execute(&call, &feed_ix(&pet, &shop, &bob)));
	assert!(message.contains("pay the shop 10"), "{message}");

	// With 10 WUSD the pet pays the shop, which sells it a meal: the money ends up with the shop, the stock goes down.
	let fed = feed(&mut world, &pet, &shop, &bob);
	assert_eq!(fed.attribute("paid"), Some("10"));
	assert_eq!(world.balance(&shop, &wusd()), big(10));
	assert_eq!(world.balance(&pet, &wusd()), big(0));
	assert_eq!(world.balance(&bob, &wusd()), big(9_990));
	let state = shop_state(&world, &shop);
	assert_eq!((state.stock, state.sold, state.accounted), (4, 1, 10));
	let view = pet_of(&world, &pet, &bob);
	// A meal adds 30,000 to the 50,000 it started with, less the few seconds that passed between the calls.
	assert_eq!(view.meals, 1);
	assert!(view.fullness > 79_000 && view.fullness <= 80_000, "{}", view.fullness);

	// People buy from the shop too, attaching the price to their own call.
	let shop_only = vec![AccountMeta::writable(&shop, keeta_pet_shop::shop_id())];
	let call = world.call(&alice).with_funds([Fund::new(wusd(), 20u32)]);
	world
		.execute(&call, &Instruction::new(&shop, shop_only.clone(), data(&ShopIx::Buy { quantity: 2 })))
		.expect("buy two");
	assert_eq!(shop_state(&world, &shop).stock, 2);
	let call = world.call(&alice).with_funds([Fund::new(wusd(), 30u32)]);
	let message = contract_error(
		world.execute(&call, &Instruction::new(&shop, shop_only.clone(), data(&ShopIx::Buy { quantity: 3 }))),
	);
	assert_eq!(message, "only 2 meals left");

	// Only the admin withdraws the takings, with a memo on the SEND.
	let withdraw = ShopIx::Withdraw { to: addr(&alice) };
	let call = world.call(&bob);
	let message = contract_error(world.execute(&call, &Instruction::new(&shop, shop_only.clone(), data(&withdraw))));
	assert!(message.contains("only the admin"), "{message}");
	let call = world.call(&alice);
	let paid = world
		.execute(&call, &Instruction::new(&shop, shop_only, data(&withdraw)))
		.expect("withdraw");
	assert!(matches!(
		paid.effects.as_slice(),
		[Effect::Send { from, to, amount, external: Some(memo), .. }]
			if *from == shop && *to == alice && *amount == big(30) && memo == "keeta pet shop takings"
	));
	assert_eq!(world.balance(&alice, &wusd()), big(10_000 - 20 + 30));
}

#[test]
fn a_starved_pet_runs_away() {
	let (mut world, pet, _shop) = pet_world(5);
	let bob = world.bob.clone();
	adopt(&mut world, &pet, &bob, "Smoke");
	// Half full, it is empty after 100,000 seconds, and leaves a day later.
	world.advance(50 * 60 * 60 * 1000);
	assert_eq!(pet_of(&world, &pet, &bob).mood, Mood::Starving);
	world.advance(2 * 60 * 60 * 1000);
	assert_eq!(pet_of(&world, &pet, &bob).mood, Mood::RanAway);

	let call = world.call(&bob);
	let message = contract_error(world.execute(&call, &pet_ix(&pet, &bob, &PetIx::Play)));
	assert!(message.contains("ran away"), "{message}");
	let message = contract_error(train(&mut world, &pet, &bob, Skill::Agility));
	assert!(message.contains("ran away"), "{message}");
	adopt(&mut world, &pet, &bob, "Pixel");
	assert_eq!(pet_of(&world, &pet, &bob).level, 1);
}

#[test]
fn contract_sends_follow_the_ledgers_permissions() {
	let (mut world, pet, shop) = pet_world(5);
	let token = wusd();
	let (alice, bob) = (world.alice.clone(), world.bob.clone());
	adopt(&mut world, &pet, &bob, "Pixel");
	feed(&mut world, &pet, &shop, &bob);

	let withdraw = |to: &str| {
		let accounts = vec![AccountMeta::writable(&shop, keeta_pet_shop::shop_id())];
		Instruction::new(&shop, accounts, data(&ShopIx::Withdraw { to: addr(to) }))
	};

	// The contract cannot send into a storage account that does not let it
	// hold tokens, and the whole call fails.
	let vault = generate_identifier_ref(7, KeyPairType::STORAGE, 0).to_string();
	let call = world.call(&alice);
	let message = ledger_error(world.execute(&call, &withdraw(&vault)));
	assert!(message.contains("does not let"), "{message}");
	assert_eq!(world.balance(&shop, &token), big(10));

	let call = world.call(&alice);
	world
		.execute(&call, &withdraw(&bob))
		.expect("withdraw to bob");
	assert_eq!(world.balance(&bob, &token), big(10_000));
	assert_eq!(world.balance(&shop, &token), big(0));
}

#[test]
fn caring_for_a_pet_levels_it_up() {
	let (mut world, pet, shop) = pet_world(50);
	let bob = world.bob.clone();
	adopt(&mut world, &pet, &bob, "Pixel");

	// A meal is worth 10, a game 20: 50 reaches level 2, and the pet cheers up.
	let fed = feed(&mut world, &pet, &shop, &bob);
	assert_eq!(fed.attribute("level_up"), Some("false"));
	play(&mut world, &pet, &bob);
	let before = pet_of(&world, &pet, &bob);
	assert_eq!((before.xp, before.level), (30, 1));
	let played = play(&mut world, &pet, &bob);
	assert_eq!(played.attribute("level_up"), Some("true"));
	let after = pet_of(&world, &pet, &bob);
	assert_eq!((after.xp, after.level, after.level_xp, after.next_level_xp, after.skill_cap), (50, 2, 50, 150, 10));
	// The game's own joy, then the level's (capped at full).
	let expected = (before.happiness + keeta_pet::PLAY + keeta_pet::LEVEL_UP_JOY).min(keeta_pet::MAX_STAT);
	assert!(after.happiness <= expected && after.happiness + 100 > expected, "{}", after.happiness);

	// A meal for a pet already overfed earns nothing.
	while pet_of(&world, &pet, &bob).fullness <= keeta_pet::OVERFED_ABOVE {
		feed(&mut world, &pet, &shop, &bob);
	}
	let xp = pet_of(&world, &pet, &bob).xp;
	let overfed = feed(&mut world, &pet, &shop, &bob);
	assert_eq!(overfed.attribute("overfed"), Some("true"));
	assert_eq!(pet_of(&world, &pet, &bob).xp, xp);
}

#[test]
fn a_pet_trains_when_fed_cheerful_and_rested() {
	let (mut world, pet, shop) = pet_world(50);
	let bob = world.bob.clone();
	adopt(&mut world, &pet, &bob, "Pixel");

	// A content pet (50% fed, 50% happy) learns a point at a time, and the session tires it.
	let before = pet_of(&world, &pet, &bob);
	let trained = train(&mut world, &pet, &bob, Skill::Strength).expect("train");
	let trained_at = world.time_millis as u64 / 1000;
	assert_eq!(trained.attribute("skill"), Some("strength"));
	assert_eq!(trained.attribute("value"), Some("1"));
	let after = pet_of(&world, &pet, &bob);
	assert_eq!((after.skills.strength, after.trainings, after.xp), (1, 1, keeta_pet::TRAIN_XP));
	assert!(after.fullness <= before.fullness - keeta_pet::TRAIN_HUNGER);
	assert!(after.happiness <= before.happiness - keeta_pet::TRAIN_FATIGUE);

	// Then it rests a minute, whatever it trains next.
	let message = contract_error(train(&mut world, &pet, &bob, Skill::Smarts));
	assert_eq!(message, "your pet is resting; it can train again in 59 seconds");
	assert_eq!(after.train_ready_at, trained_at + keeta_pet::TRAIN_COOLDOWN);
	world.advance(60 * 1000);

	// A happy pet learns twice as fast.
	cheer_up(&mut world, &pet, &shop, &bob);
	let trained = train(&mut world, &pet, &bob, Skill::Smarts).expect("train");
	assert_eq!(trained.attribute("value"), Some("2"));

	// Too hungry, or too bored, it will not train.
	while pet_of(&world, &pet, &bob).fullness >= keeta_pet::TRAIN_MIN_FULLNESS {
		world.advance(10 * 60 * 1000);
	}
	let message = contract_error(train(&mut world, &pet, &bob, Skill::Agility));
	assert_eq!(message, "your pet is too hungry to train");
	loop {
		let view = pet_of(&world, &pet, &bob);
		if view.fullness < 40_000 {
			feed(&mut world, &pet, &shop, &bob);
		} else if view.happiness >= keeta_pet::TRAIN_MIN_HAPPINESS {
			world.advance(10 * 60 * 1000);
		} else {
			break;
		}
	}
	let message = contract_error(train(&mut world, &pet, &bob, Skill::Agility));
	assert_eq!(message, "your pet is too bored to train; play with it first");
}

#[test]
fn a_skill_grows_only_as_far_as_the_pets_level_allows() {
	let (mut world, pet, shop) = pet_world(500);
	let bob = world.bob.clone();
	adopt(&mut world, &pet, &bob, "Pixel");

	// Train strength alone, keeping the pet happy, until it reaches the cap its level sets.
	let message = loop {
		get_ready(&mut world, &pet, &shop, &bob);
		let view = pet_of(&world, &pet, &bob);
		assert!(view.skills.strength <= view.skill_cap, "{view:?}");
		if let Err(error) = train(&mut world, &pet, &bob, Skill::Strength) {
			break contract_error(Err::<(), _>(error));
		}
	};
	let view = pet_of(&world, &pet, &bob);
	assert_eq!(view.skills.strength, view.skill_cap);
	assert_eq!(message, format!("its strength is as high as level {} allows; level up to train it further", view.level));

	// Its other skills can still grow, and a new level raises the cap.
	train(&mut world, &pet, &bob, Skill::Agility).expect("train another skill");
	let level = view.level;
	while pet_of(&world, &pet, &bob).level == level {
		get_ready(&mut world, &pet, &shop, &bob);
		train(&mut world, &pet, &bob, Skill::Agility).expect("train agility");
	}
	get_ready(&mut world, &pet, &shop, &bob);
	train(&mut world, &pet, &bob, Skill::Strength).expect("train strength at the new level");
	let view = pet_of(&world, &pet, &bob);
	assert!(view.skills.strength > keeta_pet::skill_cap(level), "{view:?}");
}

#[test]
fn every_pets_level_and_skills_are_in_the_view() {
	let (mut world, pet, shop) = pet_world(50);
	let (alice, bob) = (world.alice.clone(), world.bob.clone());
	adopt(&mut world, &pet, &alice, "Biscuit");
	adopt(&mut world, &pet, &bob, "Pixel");
	feed(&mut world, &pet, &shop, &bob);
	play(&mut world, &pet, &bob);
	play(&mut world, &pet, &bob);
	train(&mut world, &pet, &alice, Skill::Agility).expect("train");

	// One call reads both, as a scoreboard does: each with its owner, level and skills.
	let board = pets(&world, &pet, &[&alice, &bob]);
	let shown: Vec<_> = board
		.iter()
		.map(|view| (view.name.as_str(), view.owner, view.level, view.xp, view.skills.agility))
		.collect();
	assert_eq!(shown, [("Biscuit", addr(&alice), 1, 30, 1), ("Pixel", addr(&bob), 2, 50, 0)]);
}

#[test]
fn a_pet_earns_at_most_a_days_experience_a_day() {
	let (mut world, pet, shop) = pet_world(500);
	let bob = world.bob.clone();
	adopt(&mut world, &pet, &bob, "Pixel");

	// A new pet starts with a day's allowance, and caring for it spends it.
	assert_eq!(pet_of(&world, &pet, &bob).xp_allowance, keeta_pet::XP_PER_DAY);
	loop {
		let view = pet_of(&world, &pet, &bob);
		if view.xp_allowance == 0 {
			break;
		}
		if view.fullness < 30_000 {
			feed(&mut world, &pet, &shop, &bob);
		} else {
			play(&mut world, &pet, &bob);
		}
	}
	let before = pet_of(&world, &pet, &bob);
	assert_eq!(before.xp, keeta_pet::XP_PER_DAY);

	// Past it, a game still counts and cheers the pet up, but earns nothing.
	let played = play(&mut world, &pet, &bob);
	assert_eq!(played.attribute("xp"), Some("0"));
	let after = pet_of(&world, &pet, &bob);
	assert_eq!((after.xp, after.plays), (before.xp, before.plays + 1));

	// Training waits for the allowance to hold a session's experience.
	let message = contract_error(train(&mut world, &pet, &bob, Skill::Smarts));
	assert!(
		message.starts_with("your pet has earned all the experience it can for now; it can train again in ")
			&& message.ends_with(" minutes"),
		"{message}"
	);

	// A day later it has earned a day's experience back.
	world.advance(24 * 60 * 60 * 1000);
	assert_eq!(pet_of(&world, &pet, &bob).xp_allowance, keeta_pet::XP_PER_DAY);
	cheer_up(&mut world, &pet, &shop, &bob);
	let trained = train(&mut world, &pet, &bob, Skill::Smarts).expect("train");
	assert_eq!(trained.attribute("level_up"), Some("false"));
}
