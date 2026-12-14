//! A virtual pet, one per account.
//!
//! A pet's fullness and happiness fall as time passes. Its food comes
//! from a shop, another contract ([`keeta_pet_shop`]): to feed, the owner
//! attaches the meal's price in the shop's token, and the pet pays the shop
//! and buys the meal from it, all in the one call. If the shop refuses (the
//! wrong token or amount, no stock, or a token the pet or shop may not
//! hold), the whole call fails. Playing is free but makes the pet a little
//! hungry. A pet left at zero fullness for `RUN_AWAY_AFTER` seconds runs
//! away, and its owner can adopt another.
//!
//! Caring for a pet earns it experience, and experience raises its level.
//! A pet earns at most `XP_PER_DAY` experience a day: its allowance refills
//! a point every `SECONDS_PER_XP` seconds and holds up to two days, so a
//! player who checks in once a day progresses as fast as one who never
//! stops. Past the allowance, meals and games still care for the pet but
//! earn nothing, and training waits.
//! A pet trains one of its skills (strength, agility, smarts) at a time,
//! once every `TRAIN_COOLDOWN` seconds, and only while fed and in good
//! spirits; a skill grows up to `SKILL_PER_LEVEL` points for every level,
//! so a pet must level up to train further. A happy pet learns twice as
//! fast. Every pet's level and skills are in the `Pets` view, for a
//! scoreboard.
//!
//! Accounts (borsh-encoded):
//!
//! - `state_id(["config"])`: the [`Config`].
//! - `state_id(["pet", owner])`: the owner's [`Pet`].
//!
//! Every instruction lists the config first, then the pets it touches;
//! `Feed` lists the shop's account third. `Pets` is a view: it returns
//! borsh `Vec<PetView>` as of the call's time, one per listed pet account
//! that holds a pet.
//!
//! Exercises: calling another contract (`invoke`) and reading what it
//! returns, paying it (`send` with an `external` memo), funds, the call's time,
//! `set_info`, and read-only views.

use borsh::{BorshDeserialize, BorshSerialize};
use keeta_pet_shop::{Instruction as ShopInstruction, Receipt};
use keetanetwork_contract_std::{
	attribute, bail, ensure, entrypoint, invoke, return_data, send, set_info, set_return_data, state_id, Address,
	Context, ContractResult, StateId,
};

/// Stats are kept in thousandths so decay stays exact in integers.
pub const MAX_STAT: u64 = 100_000;
/// Fullness and happiness each fall by one every `DECAY_SECONDS`: from full
/// to empty in about two and a third days, a seventh of it in a night's sleep.
pub const DECAY_SECONDS: u64 = 2;
pub const MEAL: u64 = 30_000;
/// Feeding above this makes the pet overfed and grumpy.
pub const OVERFED_ABOVE: u64 = 90_000;
pub const OVERFED_PENALTY: u64 = 10_000;
pub const PLAY: u64 = 25_000;
pub const PLAY_HUNGER: u64 = 5_000;
/// Too hungry to play below this.
pub const PLAY_MIN_FULLNESS: u64 = 10_000;
/// Seconds at zero fullness before a pet runs away: about three days after its last full meal.
pub const RUN_AWAY_AFTER: u64 = 24 * 60 * 60;
pub const MAX_NAME: usize = 24;

/// Experience for a meal (none when the pet was already overfed), a game and
/// a training session.
pub const FEED_XP: u64 = 10;
pub const PLAY_XP: u64 = 20;
pub const TRAIN_XP: u64 = 30;
pub const MAX_LEVEL: u32 = 50;
/// Experience to reach level `n` is `LEVEL_XP * n * (n - 1)`: 50 for level
/// 2, 150 for level 3, 300 for level 4.
pub const LEVEL_XP: u64 = 25;
/// Happiness a pet gains when it levels up.
pub const LEVEL_UP_JOY: u64 = 20_000;

/// The most experience a pet earns in a day: level `MAX_LEVEL` takes about
/// 340 days. The allowance refills a point every `SECONDS_PER_XP` seconds.
pub const XP_PER_DAY: u64 = 180;
pub const SECONDS_PER_XP: u64 = 24 * 60 * 60 / XP_PER_DAY;
/// The allowance holds up to two days of experience, so a day away loses
/// nothing; a new pet starts with one day's.
pub const XP_ALLOWANCE_MAX: u64 = 2 * XP_PER_DAY;

/// Seconds between training sessions.
pub const TRAIN_COOLDOWN: u64 = 60;
/// Too hungry, or too bored, to train below these.
pub const TRAIN_MIN_FULLNESS: u64 = 20_000;
pub const TRAIN_MIN_HAPPINESS: u64 = 20_000;
/// What a session costs the pet.
pub const TRAIN_HUNGER: u64 = 8_000;
pub const TRAIN_FATIGUE: u64 = 6_000;
/// A skill's cap is this many points per level, up to `MAX_SKILL`.
pub const SKILL_PER_LEVEL: u16 = 5;
pub const MAX_SKILL: u16 = 250;

#[derive(BorshSerialize, BorshDeserialize, Clone, Debug, PartialEq)]
#[cfg_attr(not(target_os = "solana"), derive(borsh::BorshSchema))]
pub struct Config {
	pub admin: Address,
	/// The shop contract the pet buys its food from
	pub shop: Address,
}

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(target_os = "solana"), derive(borsh::BorshSchema))]
pub enum Skill {
	Strength,
	Agility,
	Smarts,
}

impl Skill {
	pub fn name(self) -> &'static str {
		match self {
			Skill::Strength => "strength",
			Skill::Agility => "agility",
			Skill::Smarts => "smarts",
		}
	}
}

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(not(target_os = "solana"), derive(borsh::BorshSchema))]
pub struct Skills {
	pub strength: u16,
	pub agility: u16,
	pub smarts: u16,
}

impl Skills {
	pub fn get_mut(&mut self, skill: Skill) -> &mut u16 {
		match skill {
			Skill::Strength => &mut self.strength,
			Skill::Agility => &mut self.agility,
			Skill::Smarts => &mut self.smarts,
		}
	}
}

#[derive(BorshSerialize, BorshDeserialize, Clone, Debug, PartialEq)]
#[cfg_attr(not(target_os = "solana"), derive(borsh::BorshSchema))]
pub struct Pet {
	pub owner: Address,
	pub name: String,
	pub born: u64,
	/// When `fullness` and `happiness` were last written, in seconds
	pub updated: u64,
	pub fullness: u64,
	pub happiness: u64,
	pub meals: u64,
	pub plays: u64,
	pub xp: u64,
	pub skills: Skills,
	pub trainings: u64,
	/// When the pet last trained, in seconds (0 if it never has)
	pub last_trained: u64,
	/// The experience allowance is what has refilled since this time, up to
	/// `XP_ALLOWANCE_MAX`; earning experience moves it forward
	pub allowance_from: u64,
}

#[derive(BorshSerialize, BorshDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(not(target_os = "solana"), derive(borsh::BorshSchema))]
pub enum Mood {
	Happy,
	Content,
	Hungry,
	Bored,
	Starving,
	RanAway,
}

/// A pet as it is at the call's time.
#[derive(BorshSerialize, BorshDeserialize, Clone, Debug, PartialEq)]
#[cfg_attr(not(target_os = "solana"), derive(borsh::BorshSchema))]
pub struct PetView {
	pub owner: Address,
	pub name: String,
	pub born: u64,
	pub age_seconds: u64,
	/// 0 to 100000 (thousandths of a percent point)
	pub fullness: u64,
	pub happiness: u64,
	pub mood: Mood,
	pub meals: u64,
	pub plays: u64,
	pub xp: u64,
	pub level: u32,
	/// The experience the pet's level started at, and the next level's (the
	/// same at `MAX_LEVEL`)
	pub level_xp: u64,
	pub next_level_xp: u64,
	pub skills: Skills,
	/// How far each skill can grow at this level
	pub skill_cap: u16,
	pub trainings: u64,
	/// When the pet may train next, in seconds: rested, with the allowance
	/// for a session
	pub train_ready_at: u64,
	/// The experience the pet may still earn, and when its allowance is full
	/// (in the past when it is)
	pub xp_allowance: u64,
	pub xp_allowance_full_at: u64,
}

#[derive(BorshSerialize, BorshDeserialize, Debug)]
#[cfg_attr(not(target_os = "solana"), derive(borsh::BorshSchema))]
pub enum Instruction {
	/// Accounts: config (writable). Name the shop; the caller becomes the
	/// admin. Only once.
	Init { shop: Address },
	/// Accounts: config, the caller's pet (writable). Allowed when you have
	/// no pet, or yours ran away.
	Adopt { name: String },
	/// Accounts: config, the caller's pet (writable), the shop's account
	/// (writable). Attach the meal's price in the shop's token: the pet buys
	/// the meal from the shop with it.
	Feed,
	/// Accounts: config, the caller's pet (writable).
	Play,
	/// Accounts: config (writable). Admin only: buy food from another shop.
	SetShop { shop: Address },
	/// Accounts: config, then any pet accounts. Returns `Vec<PetView>`.
	Pets,
	/// Accounts: config, the caller's pet (writable). Train one skill.
	Train { skill: Skill },
}

/// The config account's id.
pub fn config_id() -> StateId {
	state_id(&[b"config"])
}

/// The id of `owner`'s pet account.
pub fn pet_id(owner: &Address) -> StateId {
	state_id(&[b"pet", &owner.0])
}

/// The experience a pet needs to reach `level`.
pub fn xp_for_level(level: u32) -> u64 {
	let level = u64::from(level.clamp(1, MAX_LEVEL));
	LEVEL_XP * level * (level - 1)
}

pub fn level_for_xp(xp: u64) -> u32 {
	let mut level = 1;
	while level < MAX_LEVEL && xp_for_level(level + 1) <= xp {
		level += 1;
	}
	level
}

/// How far each skill can grow at `level`.
pub fn skill_cap(level: u32) -> u16 {
	let cap = u32::from(SKILL_PER_LEVEL).saturating_mul(level);
	cap.min(u32::from(MAX_SKILL)) as u16
}

/// The experience `pet` may still earn at `now`.
pub fn xp_allowance(pet: &Pet, now: u64) -> u64 {
	(now.saturating_sub(pet.allowance_from) / SECONDS_PER_XP).min(XP_ALLOWANCE_MAX)
}

/// When `pet`'s allowance holds `xp` (in the past if it already does).
fn allowance_holds_at(pet: &Pet, xp: u64) -> u64 {
	pet.allowance_from + xp.min(XP_ALLOWANCE_MAX) * SECONDS_PER_XP
}

entrypoint!(process);

fn process(ctx: &mut Context) -> ContractResult {
	let instruction = Instruction::try_from_slice(ctx.data)?;
	let now = ctx.time_seconds();

	if let Instruction::Init { shop } = instruction {
		ctx.no_funds()?;
		let caller = ctx.caller;
		let config = ctx.own_account(0, &config_id())?;
		ensure!(config.is_empty(), "already initialized");
		config.store(&Config { admin: caller, shop })?;
		set_info("KEETA_PET", "A virtual pet contract", "");
		attribute("action", "init");
		return Ok(());
	}

	let Some(config) = ctx.own_account(0, &config_id())?.load::<Config>()? else {
		bail!("not initialized");
	};
	let caller = ctx.caller;

	match instruction {
		Instruction::Init { .. } => unreachable!("handled above"),
		Instruction::Adopt { name } => {
			ctx.no_funds()?;
			// Spaces trimmed (ASCII ones: Unicode's would bring their tables into the contract), and
			// characters counted by the bytes that start one (the name is valid UTF-8).
			let name = name.trim_ascii().to_string();
			let characters = name.bytes().filter(|byte| byte & 0xC0 != 0x80).count();
			ensure!(!name.is_empty() && characters <= MAX_NAME, "a name needs 1 to ", MAX_NAME, " characters");
			let account = ctx.own_account(1, &pet_id(&caller))?;
			if let Some(pet) = account.load::<Pet>()? {
				ensure!(view(&pet, now).mood == Mood::RanAway, "you already have a pet");
			}
			let pet = Pet {
				owner: caller,
				name: name.clone(),
				born: now,
				updated: now,
				fullness: MAX_STAT / 2,
				happiness: MAX_STAT / 2,
				meals: 0,
				plays: 0,
				xp: 0,
				skills: Skills::default(),
				trainings: 0,
				last_trained: 0,
				allowance_from: now.saturating_sub(XP_PER_DAY * SECONDS_PER_XP),
			};
			account.store(&pet)?;
			attribute("action", "adopt");
			attribute("name", name);
		}
		Instruction::Feed => {
			let &[fund] = ctx.funds.as_slice() else {
				bail!("attach the meal's price, in the shop's token");
			};
			let shop_listed = ctx
				.accounts
				.get(2)
				.is_some_and(|account| account.owner() == config.shop);
			ensure!(shop_listed, "list the shop's account third");
			let account = ctx.own_account(1, &pet_id(&caller))?;
			let mut pet = living_pet(account.load()?, now)?;
			// Buy the meal: pay the shop, then have it count the payment and sell. Either step failing fails the call.
			send(&config.shop, &fund.token, fund.amount, Some("keeta pet meal"));
			invoke(&config.shop, &[(2, true)], &borsh::to_vec(&ShopInstruction::Buy { quantity: 1 })?);
			let receipt = Receipt::try_from_slice(&return_data())?;
			let overfed = pet.fullness > OVERFED_ABOVE;
			pet.fullness = (pet.fullness + MEAL).min(MAX_STAT);
			if overfed {
				pet.happiness = pet.happiness.saturating_sub(OVERFED_PENALTY);
			}
			pet.meals += 1;
			let (earned, leveled_up) = gain_xp(&mut pet, if overfed { 0 } else { FEED_XP }, now);
			account.store(&pet)?;
			attribute("action", "feed");
			attribute("paid", receipt.paid);
			attribute("overfed", overfed);
			attribute("fullness", pet.fullness);
			attribute("xp", earned);
			attribute("level_up", leveled_up);
		}
		Instruction::Play => {
			ctx.no_funds()?;
			let account = ctx.own_account(1, &pet_id(&caller))?;
			let mut pet = living_pet(account.load()?, now)?;
			ensure!(pet.fullness >= PLAY_MIN_FULLNESS, "your pet is too hungry to play");
			pet.happiness = (pet.happiness + PLAY).min(MAX_STAT);
			pet.fullness -= PLAY_HUNGER;
			pet.plays += 1;
			let (earned, leveled_up) = gain_xp(&mut pet, PLAY_XP, now);
			account.store(&pet)?;
			attribute("action", "play");
			attribute("happiness", pet.happiness);
			attribute("xp", earned);
			attribute("level_up", leveled_up);
		}
		Instruction::Train { skill } => {
			ctx.no_funds()?;
			let account = ctx.own_account(1, &pet_id(&caller))?;
			let mut pet = living_pet(account.load()?, now)?;
			let rested_at = rested_at(&pet);
			ensure!(now >= rested_at, "your pet is resting; it can train again in ", rested_at - now, " seconds");
			let allowance_at = allowance_holds_at(&pet, TRAIN_XP);
			if now < allowance_at {
				let minutes = (allowance_at - now).div_ceil(60);
				bail!(
					"your pet has earned all the experience it can for now; it can train again in ",
					minutes,
					if minutes == 1 { " minute" } else { " minutes" }
				);
			}
			ensure!(pet.fullness >= TRAIN_MIN_FULLNESS, "your pet is too hungry to train");
			ensure!(pet.happiness >= TRAIN_MIN_HAPPINESS, "your pet is too bored to train; play with it first");
			let level = level_for_xp(pet.xp);
			let cap = skill_cap(level);
			let happy = mood_of(pet.fullness, pet.happiness) == Mood::Happy;
			let value = pet.skills.get_mut(skill);
			ensure!(*value < cap, "its ", skill.name(), " is as high as level ", level, " allows; level up to train it further");
			*value = (*value + if happy { 2 } else { 1 }).min(cap);
			let trained_to = *value;
			pet.fullness -= TRAIN_HUNGER;
			pet.happiness -= TRAIN_FATIGUE;
			pet.trainings += 1;
			pet.last_trained = now;
			let (_, leveled_up) = gain_xp(&mut pet, TRAIN_XP, now);
			account.store(&pet)?;
			attribute("action", "train");
			attribute("skill", skill.name());
			attribute("value", trained_to);
			attribute("level_up", leveled_up);
		}
		Instruction::SetShop { shop } => {
			ctx.no_funds()?;
			ensure!(caller == config.admin, "only the admin can change the shop");
			ctx.own_account(0, &config_id())?
				.store(&Config { shop, ..config })?;
			attribute("action", "shop");
		}
		Instruction::Pets => {
			let mut views = Vec::new();
			for account in &ctx.accounts[1..] {
				if account.owner() != ctx.contract {
					continue;
				}
				if let Some(pet) = account.load::<Pet>()? {
					views.push(view(&pet, now));
				}
			}
			set_return_data(&borsh::to_vec(&views)?);
		}
	}
	Ok(())
}

/// Add as much of `xp` as the allowance holds; a pet that reaches a new level
/// cheers up. What it earned, and whether it leveled up.
fn gain_xp(pet: &mut Pet, xp: u64, now: u64) -> (u64, bool) {
	let earned = xp.min(xp_allowance(pet, now));
	// From a full allowance, refilling starts now: what it could not hold is gone.
	let refilling_from = pet
		.allowance_from
		.max(now.saturating_sub(XP_ALLOWANCE_MAX * SECONDS_PER_XP));
	pet.allowance_from = refilling_from + earned * SECONDS_PER_XP;
	let before = level_for_xp(pet.xp);
	pet.xp = pet.xp.saturating_add(earned);
	let leveled_up = level_for_xp(pet.xp) > before;
	if leveled_up {
		pet.happiness = (pet.happiness + LEVEL_UP_JOY).min(MAX_STAT);
	}
	(earned, leveled_up)
}

/// A pet that never trained may train at once.
fn rested_at(pet: &Pet) -> u64 {
	if pet.trainings == 0 {
		0
	} else {
		pet.last_trained + TRAIN_COOLDOWN
	}
}

fn train_ready_at(pet: &Pet) -> u64 {
	rested_at(pet).max(allowance_holds_at(pet, TRAIN_XP))
}

/// The pet with decay applied up to `now`, unless it ran away.
fn living_pet(pet: Option<Pet>, now: u64) -> ContractResult<Pet> {
	let Some(pet) = pet else {
		bail!("you have no pet; adopt one first");
	};
	ensure!(view(&pet, now).mood != Mood::RanAway, "your pet ran away; adopt a new one");
	let (fullness, happiness) = decayed(&pet, now);
	// Forward by whole steps only, so the part of a step already under way still counts.
	let updated = pet.updated + decay_steps(&pet, now) * DECAY_SECONDS;
	Ok(Pet { updated, fullness, happiness, ..pet })
}

fn decay_steps(pet: &Pet, now: u64) -> u64 {
	now.saturating_sub(pet.updated) / DECAY_SECONDS
}

fn decayed(pet: &Pet, now: u64) -> (u64, u64) {
	let steps = decay_steps(pet, now);
	(pet.fullness.saturating_sub(steps), pet.happiness.saturating_sub(steps))
}

/// The mood of a pet that has not run away.
fn mood_of(fullness: u64, happiness: u64) -> Mood {
	if fullness == 0 {
		Mood::Starving
	} else if fullness < MAX_STAT / 4 {
		Mood::Hungry
	} else if happiness < MAX_STAT / 4 {
		Mood::Bored
	} else if fullness >= MAX_STAT * 7 / 10 && happiness >= MAX_STAT * 7 / 10 {
		Mood::Happy
	} else {
		Mood::Content
	}
}

pub fn view(pet: &Pet, now: u64) -> PetView {
	let (fullness, happiness) = decayed(pet, now);
	let empty_at = pet.updated + pet.fullness * DECAY_SECONDS;
	let mood = if fullness == 0 && now.saturating_sub(empty_at) >= RUN_AWAY_AFTER {
		Mood::RanAway
	} else {
		mood_of(fullness, happiness)
	};
	let level = level_for_xp(pet.xp);
	PetView {
		owner: pet.owner,
		name: pet.name.clone(),
		born: pet.born,
		age_seconds: now.saturating_sub(pet.born),
		fullness,
		happiness,
		mood,
		meals: pet.meals,
		plays: pet.plays,
		xp: pet.xp,
		level,
		level_xp: xp_for_level(level),
		next_level_xp: xp_for_level(level + 1),
		skills: pet.skills,
		skill_cap: skill_cap(level),
		trainings: pet.trainings,
		train_ready_at: train_ready_at(pet),
		xp_allowance: xp_allowance(pet, now),
		xp_allowance_full_at: allowance_holds_at(pet, XP_ALLOWANCE_MAX),
	}
}

/// What the contract's instruction data, state accounts and views look
/// like, for explorers and other tools (off-chain only; see
/// `keetanetwork_contract_std::interface`).
#[cfg(not(target_os = "solana"))]
pub fn contract_interface() -> keetanetwork_contract_std::interface::Interface {
	use keetanetwork_contract_std::interface::{Interface, Seed};
	Interface::new("keeta-pet")
		.instruction::<Instruction>()
		.account::<Config>("config", &[Seed::bytes(b"config")])
		.account::<Pet>("pet", &[Seed::bytes(b"pet"), Seed::address("owner")])
		.view::<Vec<PetView>>("Pets")
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn each_level_needs_more_experience_than_the_last() {
		assert_eq!(level_for_xp(0), 1);
		assert_eq!(level_for_xp(49), 1);
		assert_eq!(level_for_xp(50), 2);
		assert_eq!(level_for_xp(149), 2);
		assert_eq!(level_for_xp(150), 3);
		assert_eq!(level_for_xp(300), 4);
		assert_eq!(level_for_xp(u64::MAX), MAX_LEVEL);
		for level in 1..MAX_LEVEL {
			assert_eq!(level_for_xp(xp_for_level(level)), level);
			assert_eq!(level_for_xp(xp_for_level(level + 1) - 1), level);
		}
	}

	#[test]
	fn a_skill_grows_with_the_level_up_to_its_maximum() {
		assert_eq!(skill_cap(1), 5);
		assert_eq!(skill_cap(2), 10);
		assert_eq!(skill_cap(20), 100);
		assert_eq!(skill_cap(MAX_LEVEL), MAX_SKILL);
	}

	const DAY: u64 = 24 * 60 * 60;
	const NOW: u64 = 1_767_225_600;

	fn pet(allowance_from: u64) -> Pet {
		Pet {
			owner: Address([1; 34]),
			name: "Pixel".into(),
			born: NOW,
			updated: NOW,
			fullness: MAX_STAT,
			happiness: MAX_STAT,
			meals: 0,
			plays: 0,
			xp: 160,
			skills: Skills { strength: 3, agility: 0, smarts: 1 },
			trainings: 4,
			last_trained: NOW,
			allowance_from,
		}
	}

	#[test]
	fn the_view_shows_the_level_and_when_the_pet_may_train() {
		let pet = pet(NOW - DAY);
		let shown = view(&pet, NOW + 10);
		assert_eq!((shown.level, shown.level_xp, shown.next_level_xp), (3, 150, 300));
		assert_eq!(shown.skill_cap, 15);
		assert_eq!(shown.train_ready_at, NOW + TRAIN_COOLDOWN);
		assert_eq!((shown.xp_allowance, shown.xp_allowance_full_at), (XP_PER_DAY, NOW + DAY));
		assert!(view(&Pet { trainings: 0, last_trained: 0, ..pet.clone() }, NOW + 10).train_ready_at <= NOW + 10);
		// With the allowance spent, training waits for it to hold a session's experience.
		let spent = view(&Pet { allowance_from: NOW, ..pet }, NOW + 10);
		assert_eq!((spent.xp_allowance, spent.train_ready_at), (0, NOW + TRAIN_XP * SECONDS_PER_XP));
	}

	#[test]
	fn the_allowance_refills_a_days_experience_a_day_and_holds_two() {
		let mut pet = pet(NOW);
		assert_eq!(xp_allowance(&pet, NOW), 0);
		assert_eq!(xp_allowance(&pet, NOW + DAY / 2), XP_PER_DAY / 2);
		assert_eq!(xp_allowance(&pet, NOW + DAY), XP_PER_DAY);
		assert_eq!(xp_allowance(&pet, NOW + 10 * DAY), XP_ALLOWANCE_MAX);

		// Experience comes out of the allowance, and only as much as it holds.
		let at = NOW + SECONDS_PER_XP * 25 + 7;
		assert_eq!(gain_xp(&mut pet, TRAIN_XP, at).0, 25);
		assert_eq!((pet.xp, xp_allowance(&pet, at)), (185, 0));
		// The seconds toward the next point are kept.
		assert_eq!(xp_allowance(&pet, at + SECONDS_PER_XP - 7), 1);

		// A full allowance refills from when it is spent, not from when it filled.
		let later = NOW + 10 * DAY;
		assert_eq!(gain_xp(&mut pet, PLAY_XP, later).0, PLAY_XP);
		assert_eq!(xp_allowance(&pet, later), XP_ALLOWANCE_MAX - PLAY_XP);
		assert_eq!(xp_allowance(&pet, later + DAY), XP_ALLOWANCE_MAX);
	}

	#[test]
	fn fullness_and_happiness_fall_by_one_every_step_however_often_the_pet_is_seen() {
		let pet = pet(NOW);
		assert_eq!(decayed(&pet, NOW + 8 * 60 * 60), (MAX_STAT - 14_400, MAX_STAT - 14_400));
		// Written every second, the pet still loses one every two seconds.
		let mut seen = pet.clone();
		for second in 1..=101 {
			seen = living_pet(Some(seen), NOW + second).expect("living");
		}
		assert_eq!((seen.fullness, seen.updated), (MAX_STAT - 50, NOW + 100));
		assert_eq!(decayed(&seen, NOW + 102).0, MAX_STAT - 51);
		// Empty after two and a third days, gone a day later.
		let empty_at = NOW + MAX_STAT * DECAY_SECONDS;
		assert_eq!(view(&pet, empty_at).mood, Mood::Starving);
		assert_eq!(view(&pet, empty_at + RUN_AWAY_AFTER - 1).mood, Mood::Starving);
		assert_eq!(view(&pet, empty_at + RUN_AWAY_AFTER).mood, Mood::RanAway);
	}
}
