//! Separate Pinocchio program for a Phoenix-backed vault.

use phoenix_rise_ix::{
    constants::{
        get_associated_token_address, get_global_vault_address, get_trader_address,
        PROD_PHOENIX_LOG_AUTHORITY, SPL_TOKEN_PROGRAM_ID,
    },
    cpi::{
        phoenix::{
            PhoenixDeposit, PhoenixDepositArgs, PhoenixWithdraw, PhoenixWithdrawArgs,
            PlaceMarketOrder, PlaceMarketOrderArgs, RegisterTrader, RegisterTraderArgs,
        },
        CpiScratch,
    },
    types::OrderFlags,
};
use pinocchio::{
    account_info::AccountInfo,
    instruction::{Seed, Signer},
    program_error::ProgramError,
};
use solana_pubkey::Pubkey;

pub mod lifecycle;
mod processor;
pinocchio::entrypoint!(processor::process);

const MAX_ACCOUNTS: usize = 32;
const AUTHORITY_SEED: &[u8] = b"phoenix-vault";
const BPS: u128 = 10_000;

/// Obtained from validated vault state, including the approved Phoenix mint.
pub struct VaultIdentity {
    pub program: Pubkey,
    pub vault: Pubkey,
    pub collateral_mint: Pubkey,
}

impl VaultIdentity {
    pub fn authority(&self) -> (Pubkey, u8) {
        Pubkey::find_program_address(&[AUTHORITY_SEED, self.vault.as_ref()], &self.program)
    }

    fn signed<T>(
        &self,
        trader: &AccountInfo,
        trader_account: &AccountInfo,
        invoke: impl FnOnce(&[Signer<'_, '_>]) -> Result<T, ProgramError>,
    ) -> Result<T, ProgramError> {
        let (authority, bump) = self.authority();
        key(trader, authority)?;
        key(trader_account, get_trader_address(&authority, 0, 0))?;
        let bump_seed = [bump];
        let seeds = [
            Seed::from(AUTHORITY_SEED),
            Seed::from(self.vault.as_ref()),
            Seed::from(&bump_seed),
        ];
        invoke(&[Signer::from(&seeds)])
    }

    fn collateral_balance(&self, account: &AccountInfo) -> Result<u64, ProgramError> {
        let (authority, _) = self.authority();
        let ata = get_associated_token_address(&authority, &self.collateral_mint)
            .map_err(|_| ProgramError::InvalidSeeds)?;
        key(account, ata)?;
        if !account.is_owned_by(SPL_TOKEN_PROGRAM_ID.as_array()) {
            return Err(ProgramError::IllegalOwner);
        }
        let data = account.try_borrow_data()?;
        // Standard SPL Token account: mint, owner, amount, followed by state.
        if data.len() != 165
            || &data[..32] != self.collateral_mint.as_ref()
            || &data[32..64] != authority.as_ref()
            || data[108] != 1
        {
            return Err(ProgramError::InvalidAccountData);
        }
        Ok(u64::from_le_bytes(data[64..72].try_into().unwrap()))
    }

    fn validate_token_accounts(
        &self,
        global_vault: &AccountInfo,
        token_program: &AccountInfo,
    ) -> Result<(), ProgramError> {
        let address = get_global_vault_address(&self.collateral_mint)
            .map_err(|_| ProgramError::InvalidSeeds)?;
        key(global_vault, address)?;
        key(token_program, SPL_TOKEN_PROGRAM_ID)?;
        if !token_program.executable() {
            return Err(ProgramError::IncorrectProgramId);
        }
        Ok(())
    }
}

fn key(account: &AccountInfo, expected: Pubkey) -> Result<(), ProgramError> {
    if account.key() != expected.as_array() {
        return Err(ProgramError::InvalidArgument);
    }
    Ok(())
}

fn validate_program(
    program: &AccountInfo,
    log_authority: &AccountInfo,
    global_config: &AccountInfo,
    trader_account: &AccountInfo,
) -> Result<(), ProgramError> {
    use phoenix_rise_ix::constants::{PROD_PHOENIX_GLOBAL_CONFIGURATION, PROD_PHOENIX_PROGRAM_ID};
    key(program, PROD_PHOENIX_PROGRAM_ID)?;
    key(log_authority, PROD_PHOENIX_LOG_AUTHORITY)?;
    key(global_config, PROD_PHOENIX_GLOBAL_CONFIGURATION)?;
    if !program.executable()
        || !trader_account.is_owned_by(program.key())
        || !global_config.is_owned_by(program.key())
    {
        return Err(ProgramError::IncorrectProgramId);
    }
    Ok(())
}

/// Creates the default Phoenix trader account. Delegated capability
/// activation, where required, is a separate Phoenix-authorized action.
pub fn register_trader(
    vault: &VaultIdentity,
    accounts: &RegisterTrader<'_>,
    max_positions: u8,
) -> Result<(), ProgramError> {
    use phoenix_rise_ix::constants::{
        PROD_PHOENIX_GLOBAL_CONFIGURATION, PROD_PHOENIX_PROGRAM_ID, SYSTEM_PROGRAM_ID,
    };
    key(accounts.phoenix_program, PROD_PHOENIX_PROGRAM_ID)?;
    key(accounts.log_authority, PROD_PHOENIX_LOG_AUTHORITY)?;
    key(accounts.global_config, PROD_PHOENIX_GLOBAL_CONFIGURATION)?;
    key(accounts.system_program, SYSTEM_PROGRAM_ID)?;
    if !accounts.phoenix_program.executable()
        || !accounts.payer.is_signer()
        || !accounts
            .global_config
            .is_owned_by(accounts.phoenix_program.key())
        || !(32..=128).contains(&max_positions)
    {
        return Err(ProgramError::InvalidArgument);
    }
    let args =
        RegisterTraderArgs::new(u64::from(max_positions), 0, 0).with_disable_collateral_sweep(true);
    let mut scratch =
        CpiScratch::<{ RegisterTrader::ACCOUNT_COUNT }, { RegisterTrader::DATA_LEN }>::new(
            accounts.phoenix_program,
        );
    vault.signed(accounts.trader, accounts.trader_account, |signers| {
        accounts.invoke_signed(args, signers, &mut scratch)
    })
}

pub fn deposit(
    vault: &VaultIdentity,
    accounts: &PhoenixDeposit<'_>,
    amount: u64,
) -> Result<(), ProgramError> {
    validate_program(
        accounts.phoenix_program,
        accounts.log_authority,
        accounts.global_config,
        accounts.trader_account,
    )?;
    vault.validate_token_accounts(accounts.global_vault, accounts.token_program)?;
    if amount == 0 || amount > vault.collateral_balance(accounts.trader_token_account)? {
        return Err(ProgramError::InsufficientFunds);
    }
    let mut scratch =
        CpiScratch::<MAX_ACCOUNTS, { PhoenixDeposit::DATA_LEN }>::new(accounts.phoenix_program);
    vault.signed(accounts.trader, accounts.trader_account, |signers| {
        accounts.invoke_signed(PhoenixDepositArgs { amount }, signers, &mut scratch)
    })
}

/// The vault entrypoint must authorize the manager and enforce strategy limits
/// before invoking. Pass the configured market accounts from vault state.
pub fn trade(
    vault: &VaultIdentity,
    accounts: &PlaceMarketOrder<'_>,
    orderbook: Pubkey,
    spline_collection: Pubkey,
    mut order: PlaceMarketOrderArgs,
    closing: bool,
) -> Result<(), ProgramError> {
    validate_program(
        accounts.phoenix_program,
        accounts.log_authority,
        accounts.global_config,
        accounts.trader_account,
    )?;
    key(accounts.orderbook, orderbook)?;
    key(accounts.spline_collection, spline_collection)?;
    if !accounts
        .orderbook
        .is_owned_by(accounts.phoenix_program.key())
        || !accounts
            .spline_collection
            .is_owned_by(accounts.phoenix_program.key())
        || order.price_in_ticks.unwrap_or(0) == 0
        || order.num_base_lots == 0
        || order.min_base_lots_to_fill != order.num_base_lots
    {
        return Err(ProgramError::InvalidArgument);
    }
    if closing {
        order.order_flags = OrderFlags::ReduceOnly;
    }
    let mut scratch = CpiScratch::<MAX_ACCOUNTS, { PlaceMarketOrder::MAX_DATA_LEN }>::new(
        accounts.phoenix_program,
    );
    vault.signed(accounts.trader, accounts.trader_account, |signers| {
        accounts.invoke_signed(order, signers, &mut scratch)
    })
}

/// Returns only collateral credited by this call. Queued withdrawals may
/// credit zero and must be reconciled before the vault can settle.
pub fn withdraw(
    vault: &VaultIdentity,
    accounts: &PhoenixWithdraw<'_>,
    amount: u64,
) -> Result<u64, ProgramError> {
    validate_program(
        accounts.phoenix_program,
        accounts.log_authority,
        accounts.global_config,
        accounts.trader_account,
    )?;
    vault.validate_token_accounts(accounts.global_vault, accounts.token_program)?;
    if amount == 0 {
        return Err(ProgramError::InvalidArgument);
    }
    let before = vault.collateral_balance(accounts.trader_token_account)?;
    let mut scratch =
        CpiScratch::<MAX_ACCOUNTS, { PhoenixWithdraw::DATA_LEN }>::new(accounts.phoenix_program);
    vault.signed(accounts.trader, accounts.trader_account, |signers| {
        accounts.invoke_signed(PhoenixWithdrawArgs { amount }, signers, &mut scratch)
    })?;
    let after = vault.collateral_balance(accounts.trader_token_account)?;
    after
        .checked_sub(before)
        .ok_or(ProgramError::InvalidAccountData)
}

/// Allocate an already-finalized collateral balance using the original share
/// supply. The caller must burn each redeemed share exactly once.
pub fn redemption(
    settled_collateral: u64,
    total_shares: u64,
    shares: u64,
    fee_bps: u16,
) -> Result<(u64, u64), ProgramError> {
    if total_shares == 0 || shares == 0 || shares > total_shares || fee_bps > 1000 {
        return Err(ProgramError::InvalidArgument);
    }
    let gross = u128::from(settled_collateral) * u128::from(shares) / u128::from(total_shares);
    let fee = gross * u128::from(fee_bps) / BPS;
    Ok(((gross - fee) as u64, fee as u64))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redemption_uses_returned_collateral_for_gains_and_losses() {
        assert_eq!(redemption(1200, 1000, 500, 200), Ok((588, 12)));
        assert_eq!(redemption(800, 1000, 500, 200), Ok((392, 8)));
        assert_eq!(redemption(0, 1000, 500, 200), Ok((0, 0)));
    }

    #[test]
    fn claims_cannot_exceed_settled_collateral() {
        let claims = [3, 7, 17].map(|shares| redemption(20, 27, shares, 100).unwrap());
        assert!(claims.iter().map(|(payout, fee)| payout + fee).sum::<u64>() <= 20);
        assert!(redemption(20, 27, 28, 0).is_err());
        assert_eq!(
            redemption(u64::MAX, u64::MAX, u64::MAX, 0),
            Ok((u64::MAX, 0))
        );
    }
}
