//! A counter that anyone can add one to.
//!
//! The count lives in one state account of the contract's,
//! `state_id(["counter"])`, as a borsh `u64`. Each instruction lists that
//! account, and returns the count as a borsh `u64`: `Increment` after adding
//! one, `Get` as it is.

use borsh::{BorshDeserialize, BorshSerialize};
use keetanetwork_contract_std::{attribute, entrypoint, set_return_data, state_id, Context, ContractResult, StateId};

#[derive(BorshSerialize, BorshDeserialize, Debug)]
#[cfg_attr(not(target_os = "solana"), derive(borsh::BorshSchema))]
pub enum Instruction {
	/// Accounts: the counter (writable). Adds one.
	Increment,
	/// Accounts: the counter.
	Get,
}

/// The counter account's id.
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

/// What the contract's instruction data, state account and return data look
/// like, for explorers and other tools (off-chain only).
#[cfg(not(target_os = "solana"))]
pub fn contract_interface() -> keetanetwork_contract_std::interface::Interface {
	use keetanetwork_contract_std::interface::{Interface, Seed};
	Interface::new("keeta-counter")
		.instruction::<Instruction>()
		.account::<u64>("counter", &[Seed::bytes(b"counter")])
		.view::<u64>("Get")
}
