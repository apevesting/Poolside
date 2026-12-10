//! Settlement and token redemption for program-owned vault and receipt state.
//! A transaction handler must load and store both states atomically and ensure
//! each receipt is the canonical PDA for its vault and owner.

use borsh::{BorshDeserialize, BorshSerialize};
use phoenix_rise_accounts::{
    active_trader_buffer::ActiveTraderBuffer, global_config::GlobalConfig,
    global_trader_index::GlobalTraderIndex, trader::Trader, withdraw_queue::WithdrawQueue,
};
use phoenix_rise_ix::constants::{
    get_associated_token_address, get_trader_address, PROD_PHOENIX_GLOBAL_CONFIGURATION,
    PROD_PHOENIX_PROGRAM_ID, SPL_TOKEN_PROGRAM_ID,
};
use pinocchio::{
    account_info::AccountInfo,
    program_error::ProgramError,
    sysvars::{clock::Clock, Sysvar},
};
use pinocchio_token::instructions::TransferChecked;
use solana_pubkey::Pubkey;

use crate::{key, redemption, VaultIdentity};

#[derive(BorshDeserialize, BorshSerialize, Debug, PartialEq, Eq)]
pub enum Phase {
    Funding,
    Trading,
    Closing,
    Settled,
}

#[derive(BorshDeserialize, BorshSerialize)]
pub(crate) struct Market {
    pub orderbook: [u8; 32],
    pub spline: [u8; 32],
    pub short: bool,
    pub lots: u64,
    pub allocation_bps: u16,
}

pub(crate) fn valid_allocations(markets: &[Market]) -> bool {
    !markets.is_empty()
        && markets.len() <= 8
        && markets.iter().all(|market| market.allocation_bps > 0)
        && markets
            .iter()
            .map(|market| u32::from(market.allocation_bps))
            .sum::<u32>()
            == 10_000
}

#[derive(BorshDeserialize, BorshSerialize)]
pub struct Round {
    pub(crate) markets: Vec<Market>,
    pub(crate) opened: u8,
    pub(crate) phoenix_funded: bool,
    pub(crate) private: bool,
    pub(crate) members: Vec<[u8; 32]>,
    pub(crate) vault: [u8; 32],
    pub(crate) manager: [u8; 32],
    pub(crate) collateral_mint: [u8; 32],
    pub(crate) phase: Phase,
    pub(crate) shares: u64,
    pub(crate) remaining_shares: u64,
    pub(crate) cooldown_seconds: u32,
    pub(crate) fee_bps: u16,
    pub(crate) settled_collateral: u64,
    pub(crate) unlock_at: i64,
    // Existing 1024-byte accounts have zero-filled bytes here, meaning 1x.
    pub(crate) leverage: [u8; 8],
}

#[derive(BorshDeserialize, BorshSerialize)]
pub struct Receipt {
    vault: [u8; 32],
    owner: [u8; 32],
    pub(crate) shares: u64,
}

impl Receipt {
    pub fn new(vault: Pubkey, owner: Pubkey) -> Self {
        Self {
            vault: vault.to_bytes(),
            owner: owner.to_bytes(),
            shares: 0,
        }
    }
}

impl Round {
    pub fn new(
        vault: Pubkey,
        manager: Pubkey,
        collateral_mint: Pubkey,
        cooldown_seconds: u32,
        fee_bps: u16,
    ) -> Result<Self, ProgramError> {
        if cooldown_seconds > 30 * 86400 || fee_bps > 1000 {
            return Err(ProgramError::InvalidArgument);
        }
        Ok(Self {
            vault: vault.to_bytes(),
            manager: manager.to_bytes(),
            collateral_mint: collateral_mint.to_bytes(),
            phase: Phase::Funding,
            markets: Vec::new(),
            opened: 0,
            phoenix_funded: false,
            private: false,
            members: Vec::new(),
            shares: 0,
            remaining_shares: 0,
            cooldown_seconds,
            fee_bps,
            settled_collateral: 0,
            unlock_at: 0,
            leverage: [0; 8],
        })
    }

    pub fn phase(&self) -> &Phase {
        &self.phase
    }

    /// Invoke inside the same instruction that transfers the collateral.
    pub fn credit_deposit(
        &mut self,
        receipt: &mut Receipt,
        owner: &AccountInfo,
        amount: u64,
    ) -> Result<(), ProgramError> {
        self.check_receipt(receipt, owner)?;
        if self.phase != Phase::Funding || amount == 0 {
            return Err(ProgramError::InvalidArgument);
        }
        let shares = self
            .shares
            .checked_add(amount)
            .ok_or(ProgramError::ArithmeticOverflow)?;
        let depositor = receipt
            .shares
            .checked_add(amount)
            .ok_or(ProgramError::ArithmeticOverflow)?;
        self.shares = shares;
        self.remaining_shares = shares;
        receipt.shares = depositor;
        Ok(())
    }

    pub fn start_trading(&mut self, manager: &AccountInfo) -> Result<(), ProgramError> {
        self.check_manager(manager)?;
        if self.phase != Phase::Funding || self.shares == 0 {
            return Err(ProgramError::InvalidArgument);
        }
        self.phase = Phase::Trading;
        Ok(())
    }

    pub fn start_closing(&mut self, manager: &AccountInfo) -> Result<(), ProgramError> {
        self.check_manager(manager)?;
        if self.phase != Phase::Trading {
            return Err(ProgramError::InvalidArgument);
        }
        self.phase = Phase::Closing;
        Ok(())
    }

    /// Requires Phoenix to have moved the trader to cold storage. Checking
    /// just the trader PDA while it is hot misses positions stored in arenas.
    pub fn settle(
        &mut self,
        vault: &VaultIdentity,
        config: &AccountInfo,
        trader_account: &AccountInfo,
        queue: &AccountInfo,
        collateral: &AccountInfo,
        gti: &[AccountInfo],
        atb: &[AccountInfo],
    ) -> Result<(), ProgramError> {
        if self.phase != Phase::Closing
            || self.vault != vault.vault.to_bytes()
            || self.collateral_mint != vault.collateral_mint.to_bytes()
        {
            return Err(ProgramError::InvalidArgument);
        }
        verify_phoenix_exit(vault, config, trader_account, queue, gti, atb)?;
        let balance = vault.collateral_balance(collateral)?;
        let unlock = Clock::get()?
            .unix_timestamp
            .checked_add(i64::from(self.cooldown_seconds))
            .ok_or(ProgramError::ArithmeticOverflow)?;
        self.settled_collateral = balance;
        self.unlock_at = unlock;
        self.phase = Phase::Settled;
        Ok(())
    }

    pub fn quote_redemption(
        &self,
        receipt: &Receipt,
        now: i64,
    ) -> Result<(u64, u64), ProgramError> {
        if self.phase != Phase::Settled
            || now < self.unlock_at
            || receipt.vault != self.vault
            || receipt.shares > self.remaining_shares
        {
            return Err(ProgramError::InvalidArgument);
        }
        redemption(
            self.settled_collateral,
            self.shares,
            receipt.shares,
            self.fee_bps,
        )
    }

    pub fn redeem(
        &mut self,
        receipt: &mut Receipt,
        accounts: RedemptionAccounts<'_>,
    ) -> Result<u64, ProgramError> {
        self.check_receipt(receipt, accounts.owner)?;
        let vault = accounts.vault;
        if vault.vault.to_bytes() != self.vault
            || vault.collateral_mint.to_bytes() != self.collateral_mint
        {
            return Err(ProgramError::InvalidArgument);
        }
        let (paid, _) = self.quote_redemption(receipt, Clock::get()?.unix_timestamp)?;
        transfer_collateral(&accounts, paid)?;
        self.remaining_shares -= receipt.shares;
        receipt.shares = 0;
        Ok(paid)
    }

    pub(crate) fn check_manager(&self, manager: &AccountInfo) -> Result<(), ProgramError> {
        if !manager.is_signer() || manager.key() != &self.manager {
            return Err(ProgramError::MissingRequiredSignature);
        }
        Ok(())
    }

    pub(crate) fn check_receipt(
        &self,
        receipt: &Receipt,
        owner: &AccountInfo,
    ) -> Result<(), ProgramError> {
        if !owner.is_signer() || owner.key() != &receipt.owner || self.vault != receipt.vault {
            return Err(ProgramError::InvalidArgument);
        }
        Ok(())
    }
}

pub struct RedemptionAccounts<'a> {
    pub vault: &'a VaultIdentity,
    pub owner: &'a AccountInfo,
    pub authority: &'a AccountInfo,
    pub trader: &'a AccountInfo,
    pub collateral: &'a AccountInfo,
    pub mint: &'a AccountInfo,
    pub destination: &'a AccountInfo,
}

pub(crate) fn transfer_collateral(
    accounts: &RedemptionAccounts<'_>,
    amount: u64,
) -> Result<(), ProgramError> {
    let vault = accounts.vault;
    let owner = Pubkey::new_from_array(*accounts.owner.key());
    let destination = get_associated_token_address(&owner, &vault.collateral_mint)
        .map_err(|_| ProgramError::InvalidSeeds)?;
    key(accounts.destination, destination)?;
    key(accounts.mint, vault.collateral_mint)?;
    if !accounts.mint.is_owned_by(SPL_TOKEN_PROGRAM_ID.as_array()) {
        return Err(ProgramError::IllegalOwner);
    }
    let mint_data = accounts.mint.try_borrow_data()?;
    if mint_data.len() != 82 || mint_data[45] != 1 {
        return Err(ProgramError::InvalidAccountData);
    }
    let decimals = mint_data[44];
    drop(mint_data);
    if vault.collateral_balance(accounts.collateral)? < amount {
        return Err(ProgramError::InsufficientFunds);
    }
    if amount > 0 {
        vault.signed(accounts.authority, accounts.trader, |signers| {
            TransferChecked {
                from: accounts.collateral,
                mint: accounts.mint,
                to: accounts.destination,
                authority: accounts.authority,
                amount,
                decimals,
            }
            .invoke_signed(signers)
        })?;
    }
    Ok(())
}

fn verify_phoenix_exit(
    vault: &VaultIdentity,
    config: &AccountInfo,
    trader_account: &AccountInfo,
    queue: &AccountInfo,
    gti: &[AccountInfo],
    atb: &[AccountInfo],
) -> Result<(), ProgramError> {
    key(config, PROD_PHOENIX_GLOBAL_CONFIGURATION)?;
    let (authority, _) = vault.authority();
    key(trader_account, get_trader_address(&authority, 0, 0))?;
    for account in [config, trader_account, queue] {
        if !account.is_owned_by(PROD_PHOENIX_PROGRAM_ID.as_array()) {
            return Err(ProgramError::IllegalOwner);
        }
    }
    let config_data = config.try_borrow_data()?;
    let config = GlobalConfig::try_from_account_bytes(&config_data)
        .map_err(|_| ProgramError::InvalidAccountData)?;
    if queue.key() != &config.withdraw_queue_key()
        || vault.collateral_mint.as_array() != &config.canonical_token_mint_key()
    {
        return Err(ProgramError::InvalidAccountData);
    }
    let trader_data = trader_account.try_borrow_data()?;
    let trader = Trader::try_from_account_bytes(&trader_data)
        .map_err(|_| ProgramError::InvalidAccountData)?;
    let header = trader.header();
    if &header.authority != authority.as_array()
        || !trader.is_empty()
        || header.conditional_order_bits.iter().any(|&bits| bits != 0)
        || header.num_markets_with_splines != 0
        || trader.spot_collaterals().next().is_some()
        || trader.locked_deposit().is_some()
    {
        return Err(ProgramError::InvalidAccountData);
    }
    use phoenix_rise_accounts::pda::{
        derive_active_trader_buffer_address, derive_global_trader_index_address,
    };
    if gti.is_empty()
        || atb.is_empty()
        || gti[0].key() != &config.global_trader_index_header_key()
        || atb[0].key() != &config.active_trader_buffer_header_key()
    {
        return Err(ProgramError::InvalidAccountData);
    }
    for (index, account) in gti.iter().enumerate() {
        if !account.is_owned_by(PROD_PHOENIX_PROGRAM_ID.as_array())
            || account.key()
                != derive_global_trader_index_address(&PROD_PHOENIX_PROGRAM_ID, index as u16)
                    .as_array()
        {
            return Err(ProgramError::InvalidAccountData);
        }
    }
    for (index, account) in atb.iter().enumerate() {
        if !account.is_owned_by(PROD_PHOENIX_PROGRAM_ID.as_array())
            || account.key()
                != derive_active_trader_buffer_address(&PROD_PHOENIX_PROGRAM_ID, index as u16)
                    .as_array()
        {
            return Err(ProgramError::InvalidAccountData);
        }
    }
    let gti_data = gti
        .iter()
        .map(|account| account.try_borrow_data())
        .collect::<Result<Vec<_>, _>>()?;
    let atb_data = atb
        .iter()
        .map(|account| account.try_borrow_data())
        .collect::<Result<Vec<_>, _>>()?;
    let index = GlobalTraderIndex::try_from_account_buffers(gti_data.iter().map(|data| &data[..]))
        .map_err(|_| ProgramError::InvalidAccountData)?;
    let active =
        ActiveTraderBuffer::try_from_account_buffers(atb_data.iter().map(|data| &data[..]))
            .map_err(|_| ProgramError::InvalidAccountData)?;
    if header.trader_state.is_hot() {
        let trader_key = Pubkey::new_from_array(*trader_account.key());
        let node = index
            .index(&trader_key)
            .ok_or(ProgramError::InvalidAccountData)?;
        let state = index
            .get(&trader_key)
            .ok_or(ProgramError::InvalidAccountData)?;
        if state.quote_lot_collateral != 0_i64 || active.iter_entry_ids(node).next().is_some() {
            return Err(ProgramError::InvalidAccountData);
        }
    } else if !header.trader_state.is_cold()
        || header.trader_state.quote_lot_collateral != 0_i64
        || index.contains(&Pubkey::new_from_array(*trader_account.key()))
    {
        return Err(ProgramError::InvalidAccountData);
    }
    let queue_data = queue.try_borrow_data()?;
    let withdrawals = WithdrawQueue::try_from_account_bytes(&queue_data)
        .map_err(|_| ProgramError::InvalidAccountData)?;
    for entry in withdrawals.iter() {
        let request = entry.map_err(|_| ProgramError::InvalidAccountData)?.request;
        if &request.trader_key() == trader_account.key() {
            return Err(ProgramError::InvalidAccountData);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allocation_targets_must_be_positive_and_total_100_percent() {
        let market = |allocation_bps| Market {
            orderbook: [1; 32],
            spline: [2; 32],
            short: false,
            lots: 1,
            allocation_bps,
        };
        assert!(valid_allocations(&[market(2500), market(7500)]));
        assert!(!valid_allocations(&[]));
        assert!(!valid_allocations(&[market(0), market(10_000)]));
        assert!(!valid_allocations(&[market(5000), market(4999)]));
        assert!(!valid_allocations(&[market(5000), market(5001)]));
        assert!(!valid_allocations(
            &(0..9).map(|_| market(1000)).collect::<Vec<_>>()
        ));
    }

    #[test]
    fn cooldown_and_vault_binding_gate_quotes() {
        let vault = Pubkey::new_unique();
        let mut round =
            Round::new(vault, Pubkey::new_unique(), Pubkey::new_unique(), 5, 200).unwrap();
        let mut receipt = Receipt::new(vault, Pubkey::new_unique());
        receipt.shares = 500;
        assert!(round.quote_redemption(&receipt, 100).is_err());
        round.shares = 1000;
        round.remaining_shares = 1000;
        round.settled_collateral = 1200;
        round.unlock_at = 105;
        round.phase = Phase::Settled;
        assert!(round.quote_redemption(&receipt, 104).is_err());
        assert_eq!(round.quote_redemption(&receipt, 105), Ok((588, 12)));
        receipt.vault = Pubkey::new_unique().to_bytes();
        assert!(round.quote_redemption(&receipt, 105).is_err());
    }
}

/// Persist settlement in the actual program-owned vault account.
pub fn settle_account(
    vault: &VaultIdentity,
    state: &AccountInfo,
    config: &AccountInfo,
    trader: &AccountInfo,
    queue: &AccountInfo,
    collateral: &AccountInfo,
    gti: &[AccountInfo],
    atb: &[AccountInfo],
) -> Result<(), ProgramError> {
    validate_state_account(state, vault.vault, &vault.program)?;
    let mut round: Round = load_state(state)?;
    round.settle(vault, config, trader, queue, collateral, gti, atb)?;
    store_state(state, &round)
}

/// Pay against the canonical receipt, then save the burned shares and the
/// reduced share count in the same Solana transaction.
pub fn redeem_accounts(
    state: &AccountInfo,
    receipt_account: &AccountInfo,
    accounts: RedemptionAccounts<'_>,
    expected_amount: Option<u64>,
) -> Result<u64, ProgramError> {
    let vault = accounts.vault;
    validate_state_account(state, vault.vault, &vault.program)?;
    let (receipt_address, _) = Pubkey::find_program_address(
        &[
            b"phoenix-receipt",
            vault.vault.as_ref(),
            accounts.owner.key(),
        ],
        &vault.program,
    );
    validate_state_account(receipt_account, receipt_address, &vault.program)?;
    let mut round: Round = load_state(state)?;
    let mut receipt: Receipt = load_state(receipt_account)?;
    if let Some(expected) = expected_amount {
        let (paid, _) = round.quote_redemption(&receipt, Clock::get()?.unix_timestamp)?;
        if paid != expected || paid == 0 {
            return Err(ProgramError::InvalidArgument);
        }
    }
    let paid = round.redeem(&mut receipt, accounts)?;
    store_state(receipt_account, &receipt)?;
    store_state(state, &round)?;
    Ok(paid)
}

fn validate_state_account(
    account: &AccountInfo,
    address: Pubkey,
    program: &Pubkey,
) -> Result<(), ProgramError> {
    key(account, address)?;
    if !account.is_owned_by(program.as_array()) || !account.is_writable() {
        return Err(ProgramError::InvalidAccountData);
    }
    Ok(())
}

const ROUND_TAG: &[u8; 8] = b"PPRound1";
const RECEIPT_TAG: &[u8; 8] = b"PPClaim1";

pub(crate) trait TaggedState: BorshSerialize + BorshDeserialize {
    const TAG: &'static [u8; 8];
}
impl TaggedState for Round {
    const TAG: &'static [u8; 8] = ROUND_TAG;
}
impl TaggedState for Receipt {
    const TAG: &'static [u8; 8] = RECEIPT_TAG;
}

pub(crate) fn load_state<T: TaggedState>(account: &AccountInfo) -> Result<T, ProgramError> {
    let data = account.try_borrow_data()?;
    let mut cursor = data
        .strip_prefix(T::TAG)
        .ok_or(ProgramError::InvalidAccountData)?;
    T::deserialize(&mut cursor).map_err(|_| ProgramError::InvalidAccountData)
}

pub(crate) fn store_state<T: TaggedState>(
    account: &AccountInfo,
    state: &T,
) -> Result<(), ProgramError> {
    let mut data = account.try_borrow_mut_data()?;
    if !data.starts_with(T::TAG) {
        return Err(ProgramError::InvalidAccountData);
    }
    let mut cursor = &mut data[T::TAG.len()..];
    state
        .serialize(&mut cursor)
        .map_err(|_| ProgramError::AccountDataTooSmall)
}

pub(crate) fn initialize_state<T: TaggedState>(
    account: &AccountInfo,
    state: &T,
) -> Result<(), ProgramError> {
    let mut data = account.try_borrow_mut_data()?;
    if data.len() < T::TAG.len() || data.iter().any(|&byte| byte != 0) {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    data[..T::TAG.len()].copy_from_slice(T::TAG);
    drop(data);
    store_state(account, state)
}
