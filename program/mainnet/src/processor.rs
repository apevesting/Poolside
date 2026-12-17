//! Account ordering is documented alongside the mainnet program.

use borsh::BorshDeserialize;
use phoenix_rise_accounts::{
    global_config::GlobalConfig, orderbook::Orderbook, perp_asset_map::PerpAssetMap,
};
use phoenix_rise_ix::{
    constants::{
        get_associated_token_address, PROD_PHOENIX_GLOBAL_CONFIGURATION, PROD_PHOENIX_PROGRAM_ID,
        SPL_TOKEN_PROGRAM_ID,
    },
    cpi::phoenix::{
        PhoenixDeposit, PhoenixWithdraw, PlaceMarketOrder, PlaceMarketOrderArgs, RegisterTrader,
    },
    types::{OrderFlags, SelfTradeBehavior, Side},
};
use phoenix_rise_math::{
    leverage_tiers::{LeverageTier, LeverageTiers},
    quantities::BaseLots,
};
use pinocchio::{
    account_info::AccountInfo,
    instruction::{Seed, Signer},
    program_error::ProgramError,
    pubkey::Pubkey as RawKey,
    sysvars::{clock::Clock, rent::Rent, Sysvar},
    ProgramResult,
};
use pinocchio_system::instructions::CreateAccount;
use pinocchio_token::instructions::TransferChecked;
use solana_pubkey::Pubkey;

use crate::lifecycle::{
    self, initialize_state, load_state, store_state, Market, Phase, Receipt, RedemptionAccounts,
    Round,
};
use crate::{deposit, key, register_trader, trade, withdraw, VaultIdentity};

const VAULT_SPACE: usize = 1024;
const RECEIPT_SPACE: usize = 80;

#[derive(BorshDeserialize)]
struct Config {
    cooldown: u32,
    fee: u16,
    markets: Vec<Market>,
    private: bool,
}

pub fn process(program: &RawKey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let (&action, payload) = data
        .split_first()
        .ok_or(ProgramError::InvalidInstructionData)?;
    let [actor, state, exchange, rest @ ..] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if !actor.is_signer() || !state.is_writable() || !state.is_owned_by(program) {
        return Err(ProgramError::InvalidAccountData);
    }
    let (mint, perp_asset_map, quote_decimals) = exchange_config(exchange)?;
    let vault = VaultIdentity {
        program: Pubkey::new_from_array(*program),
        vault: Pubkey::new_from_array(*state.key()),
        collateral_mint: mint,
    };
    if action == 0 {
        if !state.is_signer() || !rest.is_empty() || payload.len() > 600 {
            return Err(ProgramError::InvalidArgument);
        }
        if state.data_len() < VAULT_SPACE {
            return Err(ProgramError::AccountDataTooSmall);
        }
        let mut leverage = payload;
        let config =
            Config::deserialize(&mut leverage).map_err(|_| ProgramError::InvalidInstructionData)?;
        if !lifecycle::valid_allocations(&config.markets) {
            return Err(ProgramError::InvalidArgument);
        }
        for (index, market) in config.markets.iter().enumerate() {
            if market.lots == 0
                || config.markets[..index]
                    .iter()
                    .any(|prior| prior.orderbook == market.orderbook)
            {
                return Err(ProgramError::InvalidArgument);
            }
        }
        let mut round = Round::new(
            vault.vault,
            Pubkey::new_from_array(*actor.key()),
            mint,
            config.cooldown,
            config.fee,
        )?;
        if !leverage.is_empty() {
            if leverage.len() != config.markets.len() || leverage.contains(&0) {
                return Err(ProgramError::InvalidInstructionData);
            }
            round.leverage[..leverage.len()].copy_from_slice(leverage);
        }
        round.markets = config.markets;
        round.private = config.private;
        return initialize_state(state, &round);
    }
    let mut round: Round = load_state(state)?;
    if round.vault != *state.key() || round.collateral_mint != mint.to_bytes() {
        return Err(ProgramError::InvalidAccountData);
    }
    if matches!(action, 2..=7 | 10 | 12) {
        round.check_manager(actor)?;
    }
    if matches!(action, 2 | 3 | 6 | 9 | 12) && !payload.is_empty() {
        return Err(ProgramError::InvalidInstructionData);
    }
    match action {
        1 => fund(
            program,
            actor,
            state,
            &vault,
            &mut round,
            rest,
            number(payload)?,
        )?,
        2 => {
            let [phoenix, log, authority, trader, system] = rest else {
                return Err(ProgramError::NotEnoughAccountKeys);
            };
            if round.phase != Phase::Funding {
                return Err(ProgramError::InvalidArgument);
            }
            register_trader(
                &vault,
                &RegisterTrader {
                    phoenix_program: phoenix,
                    log_authority: log,
                    global_config: exchange,
                    payer: actor,
                    trader: authority,
                    trader_account: trader,
                    system_program: system,
                },
                32,
            )?;
        }
        3 => {
            let [trader] = rest else {
                return Err(ProgramError::NotEnoughAccountKeys);
            };
            let (authority, _) = vault.authority();
            key(
                trader,
                phoenix_rise_ix::constants::get_trader_address(&authority, 0, 0),
            )?;
            if !trader.is_owned_by(PROD_PHOENIX_PROGRAM_ID.as_array()) {
                return Err(ProgramError::IllegalOwner);
            }
            let bytes = trader.try_borrow_data()?;
            let trader = phoenix_rise_accounts::trader::Trader::try_from_account_bytes(&bytes)
                .map_err(|_| ProgramError::InvalidAccountData)?;
            if trader.header().authority != authority.to_bytes()
                || !trader.header().trader_state.is_ready()
            {
                return Err(ProgramError::InvalidAccountData);
            }
            round.start_trading(actor)?;
        }
        4 => {
            if round.phase != Phase::Trading || round.phoenix_funded {
                return Err(ProgramError::InvalidArgument);
            }
            let [phoenix, log, authority, trader, token, global_vault, token_program, arenas @ ..] =
                rest
            else {
                return Err(ProgramError::NotEnoughAccountKeys);
            };
            let (gti, atb) = split_arenas(arenas, payload)?;
            deposit(
                &vault,
                &PhoenixDeposit {
                    phoenix_program: phoenix,
                    log_authority: log,
                    global_config: exchange,
                    trader: authority,
                    trader_token_account: token,
                    trader_account: trader,
                    global_vault,
                    token_program,
                    global_trader_index: gti,
                    active_trader_buffer: atb,
                    permission_account: None,
                },
                round.shares,
            )?;
            round.phoenix_funded = true;
        }
        5 => {
            let [market_index, ticks_a @ ..] = payload else {
                return Err(ProgramError::InvalidInstructionData);
            };
            if ticks_a.len() != 18 {
                return Err(ProgramError::InvalidInstructionData);
            }
            let ticks = number(&ticks_a[..8])?;
            let lots = number(&ticks_a[8..16])?;
            let closing = round.phase == Phase::Closing;
            let position = usize::from(*market_index);
            let market = round
                .markets
                .get(position)
                .ok_or(ProgramError::InvalidArgument)?;
            let bit = 1u8 << position;
            if !round.phoenix_funded || lots == 0 || lots > market.lots {
                return Err(ProgramError::InvalidArgument);
            }
            if (!closing && (round.phase != Phase::Trading || round.opened & bit != 0))
                || (closing && round.opened & bit == 0)
            {
                return Err(ProgramError::InvalidArgument);
            }
            let [phoenix, log, authority, trader, asset_map, book, spline, arenas @ ..] = rest
            else {
                return Err(ProgramError::NotEnoughAccountKeys);
            };
            let (gti, atb) = split_arenas(arenas, &ticks_a[16..])?;
            if !closing {
                if asset_map.key() != &perp_asset_map || quote_decimals != 6 {
                    return Err(ProgramError::InvalidAccountData);
                }
                let expected = allocated_lots(
                    asset_map,
                    book,
                    market,
                    round.shares,
                    ticks,
                    round.leverage[position].max(1),
                )?;
                if lots != expected {
                    return Err(ProgramError::InvalidArgument);
                }
            }
            trade(
                &vault,
                &PlaceMarketOrder {
                    phoenix_program: phoenix,
                    log_authority: log,
                    global_config: exchange,
                    trader: authority,
                    trader_account: trader,
                    perp_asset_map: asset_map,
                    global_trader_index: gti,
                    active_trader_buffer: atb,
                    orderbook: book,
                    spline_collection: spline,
                },
                Pubkey::new_from_array(market.orderbook),
                Pubkey::new_from_array(market.spline),
                PlaceMarketOrderArgs {
                    side: if market.short ^ closing {
                        Side::Ask
                    } else {
                        Side::Bid
                    },
                    price_in_ticks: Some(ticks),
                    num_base_lots: lots,
                    num_quote_lots: None,
                    min_base_lots_to_fill: lots,
                    min_quote_lots_to_fill: 0,
                    self_trade_behavior: SelfTradeBehavior::Abort,
                    match_limit: None,
                    client_order_id: 0,
                    last_valid_slot: None,
                    order_flags: OrderFlags::None,
                    cancel_existing: false,
                },
                closing,
            )?;
            if !closing {
                round.markets[position].lots = lots;
                round.opened |= bit;
            }
        }
        6 => round.start_closing(actor)?,
        7 => {
            if round.phase != Phase::Closing || payload.len() != 10 {
                return Err(ProgramError::InvalidArgument);
            }
            let [phoenix, log, authority, trader, asset_map, token, global_vault, token_program, queue, arenas @ ..] =
                rest
            else {
                return Err(ProgramError::NotEnoughAccountKeys);
            };
            let (gti, atb) = split_arenas(arenas, &payload[8..])?;
            withdraw(
                &vault,
                &PhoenixWithdraw {
                    phoenix_program: phoenix,
                    log_authority: log,
                    global_config: exchange,
                    trader: authority,
                    trader_account: trader,
                    perp_asset_map: asset_map,
                    global_vault,
                    trader_token_account: token,
                    token_program,
                    global_trader_index: gti,
                    active_trader_buffer: atb,
                    withdraw_queue: queue,
                },
                number(&payload[..8])?,
            )?;
        }
        8 => {
            let [trader, queue, collateral, arenas @ ..] = rest else {
                return Err(ProgramError::NotEnoughAccountKeys);
            };
            let (gti, atb) = split_arenas(arenas, payload)?;
            return lifecycle::settle_account(
                &vault, state, exchange, trader, queue, collateral, gti, atb,
            );
        }
        9 | 13 => {
            let expected = if action == 13 {
                Some(number(payload)?)
            } else {
                None
            };
            let [receipt, authority, trader, collateral, mint, destination, token_program] = rest
            else {
                return Err(ProgramError::NotEnoughAccountKeys);
            };
            key(token_program, SPL_TOKEN_PROGRAM_ID)?;
            lifecycle::redeem_accounts(
                state,
                receipt,
                RedemptionAccounts {
                    vault: &vault,
                    owner: actor,
                    authority,
                    trader,
                    collateral,
                    mint,
                    destination,
                },
                expected,
            )?;
            return Ok(());
        }
        10 => {
            if !round.private
                || round.phase != Phase::Funding
                || payload.len() != 32
                || !rest.is_empty()
            {
                return Err(ProgramError::InvalidArgument);
            }
            let member: [u8; 32] = payload.try_into().unwrap();
            if member == [0; 32] {
                return Err(ProgramError::InvalidArgument);
            }
            if !round.members.contains(&member) {
                if round.members.len() >= 6 {
                    return Err(ProgramError::AccountDataTooSmall);
                }
                round.members.push(member);
            }
        }
        12 => {
            collect_fees(actor, &vault, &round, rest)?;
        }
        11 => {
            refund(
                program,
                actor,
                state,
                &vault,
                &mut round,
                rest,
                number(payload)?,
            )?;
        }
        _ => return Err(ProgramError::InvalidInstructionData),
    }
    store_state(state, &round)
}

// Size each opening using the chosen leverage on the original collateral and the Phoenix
// mark and tick size. Rounding down avoids spending beyond the target budget.
fn allocated_lots(
    asset_map: &AccountInfo,
    book: &AccountInfo,
    market: &Market,
    shares: u64,
    limit_ticks: u64,
    leverage: u8,
) -> Result<u64, ProgramError> {
    if !asset_map.is_owned_by(PROD_PHOENIX_PROGRAM_ID.as_array())
        || !book.is_owned_by(PROD_PHOENIX_PROGRAM_ID.as_array())
    {
        return Err(ProgramError::IllegalOwner);
    }
    key(book, Pubkey::new_from_array(market.orderbook))?;
    let book_data = book.try_borrow_data()?;
    let orderbook = Orderbook::try_from_account_bytes(&book_data)
        .map_err(|_| ProgramError::InvalidAccountData)?;
    let symbol = orderbook
        .header()
        .asset_symbol()
        .map_err(|_| ProgramError::InvalidAccountData)?;
    let map_data = asset_map.try_borrow_data()?;
    let map = PerpAssetMap::try_from_account_bytes(&map_data)
        .map_err(|_| ProgramError::InvalidAccountData)?;
    let entry = map
        .find_by_symbol(symbol.as_str())
        .map_err(|_| ProgramError::InvalidAccountData)?
        .ok_or(ProgramError::InvalidAccountData)?;
    let params = entry.metadata.static_market_params();
    if params.market_account != *book.key()
        || params.tick_size != orderbook.header().tick_size_in_quote_lots_per_base_lot
    {
        return Err(ProgramError::InvalidAccountData);
    }
    // The vault trades through the shared Phoenix trader.
    if entry.metadata.risk_params().isolated_only != 0 {
        return Err(ProgramError::InvalidArgument);
    }
    let price = entry.metadata.oracle_price().mark_price.price;
    let slot = Clock::get()?.slot;
    if price.slot > slot || slot - price.slot > 150 {
        return Err(ProgramError::InvalidAccountData);
    }
    let mark = u128::from(price.ticks.as_inner());
    let limit = u128::from(limit_ticks);
    if limit * 100 < mark * 95 || limit * 100 > mark * 105 {
        return Err(ProgramError::InvalidArgument);
    }
    let lots = calculate_allocated_lots(
        shares,
        market.allocation_bps,
        price.ticks.as_inner(),
        params.tick_size.as_inner(),
        market.lots,
        leverage,
    )?;
    let tiers =
        LeverageTiers::new_unchecked(entry.metadata.risk_params().leverage_tiers.map(|tier| {
            LeverageTier {
                upper_bound_size: tier.upper_bound_size,
                max_leverage: tier.max_leverage,
                limit_order_risk_factor: tier.limit_order_risk_factor,
            }
        }));
    if u64::from(leverage) > tiers.get_leverage_constant(BaseLots::new(lots)).as_inner() {
        return Err(ProgramError::InvalidArgument);
    }
    Ok(lots)
}

fn calculate_allocated_lots(
    shares: u64,
    allocation_bps: u16,
    mark_ticks: u64,
    tick_size: u64,
    max_lots: u64,
    leverage: u8,
) -> Result<u64, ProgramError> {
    let price = u128::from(mark_ticks)
        .checked_mul(u128::from(tick_size))
        .ok_or(ProgramError::ArithmeticOverflow)?;
    if price == 0 || allocation_bps == 0 || allocation_bps > 10_000 || leverage == 0 {
        return Err(ProgramError::InvalidArgument);
    }
    let budget = u128::from(shares) * u128::from(allocation_bps) * u128::from(leverage) / 10_000;
    let lots = u64::try_from(budget / price).map_err(|_| ProgramError::ArithmeticOverflow)?;
    if lots == 0 || lots > max_lots {
        return Err(ProgramError::InvalidArgument);
    }
    Ok(lots)
}

#[cfg(test)]
mod allocation_tests {
    use super::calculate_allocated_lots;

    #[test]
    fn opening_size_tracks_pool_and_target() {
        assert_eq!(
            calculate_allocated_lots(1_000_000, 2500, 10, 1000, 100, 1),
            Ok(25)
        );
        assert_eq!(
            calculate_allocated_lots(2_000_000, 2500, 10, 1000, 100, 1),
            Ok(50)
        );
        assert_eq!(
            calculate_allocated_lots(1_000_000, 7500, 10, 1000, 100, 1),
            Ok(75)
        );
        assert_eq!(
            calculate_allocated_lots(1_000_001, 2500, 10, 1000, 100, 1),
            Ok(25)
        );
    }

    #[test]
    fn opening_size_multiplies_by_leverage_before_rounding() {
        assert_eq!(
            calculate_allocated_lots(1_025_000, 2500, 10, 1000, 100, 2),
            Ok(51)
        );
        assert!(calculate_allocated_lots(1_025_000, 2500, 10, 1000, 50, 2).is_err());
    }

    #[test]
    fn rejects_invalid_prices_sizes_and_caps() {
        assert!(calculate_allocated_lots(1_000_000, 2500, 0, 1000, 100, 1).is_err());
        assert!(calculate_allocated_lots(1_000_000, 0, 10, 1000, 100, 1).is_err());
        assert!(calculate_allocated_lots(1, 2500, 10, 1000, 100, 1).is_err());
        assert!(calculate_allocated_lots(1_000_000, 2500, 10, 1000, 24, 1).is_err());
    }
}

fn exchange_config(exchange: &AccountInfo) -> Result<(Pubkey, RawKey, u8), ProgramError> {
    key(exchange, PROD_PHOENIX_GLOBAL_CONFIGURATION)?;
    if !exchange.is_owned_by(PROD_PHOENIX_PROGRAM_ID.as_array()) {
        return Err(ProgramError::IllegalOwner);
    }
    let data = exchange.try_borrow_data()?;
    let config = GlobalConfig::try_from_account_bytes(&data)
        .map_err(|_| ProgramError::InvalidAccountData)?;
    Ok((
        Pubkey::new_from_array(config.canonical_token_mint_key()),
        config.perp_asset_map_key(),
        config.quote_decimals(),
    ))
}

fn number(bytes: &[u8]) -> Result<u64, ProgramError> {
    Ok(u64::from_le_bytes(
        bytes
            .try_into()
            .map_err(|_| ProgramError::InvalidInstructionData)?,
    ))
}

fn split_arenas<'a>(
    accounts: &'a [AccountInfo],
    counts: &[u8],
) -> Result<(&'a [AccountInfo], &'a [AccountInfo]), ProgramError> {
    let [gti, atb] = counts else {
        return Err(ProgramError::InvalidInstructionData);
    };
    if *gti == 0 || *atb == 0 || usize::from(*gti) + usize::from(*atb) != accounts.len() {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    Ok(accounts.split_at(usize::from(*gti)))
}

fn fund(
    program: &RawKey,
    actor: &AccountInfo,
    state: &AccountInfo,
    vault: &VaultIdentity,
    round: &mut Round,
    accounts: &[AccountInfo],
    amount: u64,
) -> ProgramResult {
    let [receipt_account, source, collateral, mint, token_program, system] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if round.phase != Phase::Funding || amount == 0 || source.key() == collateral.key() {
        return Err(ProgramError::InvalidArgument);
    }
    if round.private && actor.key() != &round.manager && !round.members.contains(actor.key()) {
        return Err(ProgramError::IllegalOwner);
    }
    key(token_program, SPL_TOKEN_PROGRAM_ID)?;
    key(system, Pubkey::new_from_array(pinocchio_system::ID))?;
    key(mint, vault.collateral_mint)?;
    if !mint.is_owned_by(SPL_TOKEN_PROGRAM_ID.as_array()) {
        return Err(ProgramError::IllegalOwner);
    }
    let decimals = *mint
        .try_borrow_data()?
        .get(44)
        .ok_or(ProgramError::InvalidAccountData)?;
    let owner = Pubkey::new_from_array(*actor.key());
    let source_key = get_associated_token_address(&owner, &vault.collateral_mint)
        .map_err(|_| ProgramError::InvalidSeeds)?;
    key(source, source_key)?;
    vault.collateral_balance(collateral)?;
    let (receipt_key, bump) = Pubkey::find_program_address(
        &[b"phoenix-receipt", state.key(), actor.key()],
        &vault.program,
    );
    key(receipt_account, receipt_key)?;
    if !receipt_account.is_writable() {
        return Err(ProgramError::InvalidAccountData);
    }
    if receipt_account.is_owned_by(&pinocchio_system::ID) {
        let bump = [bump];
        let seeds = [
            Seed::from(b"phoenix-receipt"),
            Seed::from(state.key()),
            Seed::from(actor.key()),
            Seed::from(&bump),
        ];
        let signers = [Signer::from(&seeds)];
        // Allocate already-funded PDAs too, so a direct donation cannot block deposits.
        let minimum = Rent::get()?.minimum_balance(RECEIPT_SPACE);
        let top_up = minimum.saturating_sub(receipt_account.lamports());
        if receipt_account.lamports() == 0 {
            CreateAccount {
                from: actor,
                to: receipt_account,
                lamports: minimum,
                space: RECEIPT_SPACE as u64,
                owner: program,
            }
            .invoke_signed(&signers)?;
        } else {
            use pinocchio_system::instructions::{Allocate, Assign, Transfer};
            if top_up > 0 {
                Transfer {
                    from: actor,
                    to: receipt_account,
                    lamports: top_up,
                }
                .invoke()?;
            }
            Allocate {
                account: receipt_account,
                space: RECEIPT_SPACE as u64,
            }
            .invoke_signed(&signers)?;
            Assign {
                account: receipt_account,
                owner: program,
            }
            .invoke_signed(&signers)?;
        }
        initialize_state(receipt_account, &Receipt::new(vault.vault, owner))?;
    }
    if !receipt_account.is_owned_by(program) {
        return Err(ProgramError::IllegalOwner);
    }
    let mut receipt: Receipt = load_state(receipt_account)?;
    TransferChecked {
        from: source,
        mint,
        to: collateral,
        authority: actor,
        amount,
        decimals,
    }
    .invoke()?;
    round.credit_deposit(&mut receipt, actor, amount)?;
    store_state(receipt_account, &receipt)
}

fn refund(
    program: &RawKey,
    actor: &AccountInfo,
    state: &AccountInfo,
    vault: &VaultIdentity,
    round: &mut Round,
    accounts: &[AccountInfo],
    amount: u64,
) -> ProgramResult {
    let [receipt_account, authority, trader, collateral, mint, destination, token_program] =
        accounts
    else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if round.phase != Phase::Funding || amount == 0 {
        return Err(ProgramError::InvalidArgument);
    }
    let (receipt_key, _) = Pubkey::find_program_address(
        &[b"phoenix-receipt", state.key(), actor.key()],
        &vault.program,
    );
    key(receipt_account, receipt_key)?;
    if !receipt_account.is_owned_by(program) || !receipt_account.is_writable() {
        return Err(ProgramError::IllegalOwner);
    }
    let mut receipt: Receipt = load_state(receipt_account)?;
    round.check_receipt(&receipt, actor)?;
    let remaining = receipt
        .shares
        .checked_sub(amount)
        .ok_or(ProgramError::InsufficientFunds)?;
    let shares = round
        .shares
        .checked_sub(amount)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    key(token_program, SPL_TOKEN_PROGRAM_ID)?;
    lifecycle::transfer_collateral(
        &RedemptionAccounts {
            vault,
            owner: actor,
            authority,
            trader,
            collateral,
            mint,
            destination,
        },
        amount,
    )?;
    receipt.shares = remaining;
    round.shares = shares;
    round.remaining_shares = shares;
    store_state(receipt_account, &receipt)
}

fn collect_fees(
    manager: &AccountInfo,
    vault: &VaultIdentity,
    round: &Round,
    accounts: &[AccountInfo],
) -> ProgramResult {
    let [authority, trader, collateral, mint, destination, token_program] = accounts else {
        return Err(ProgramError::NotEnoughAccountKeys);
    };
    if round.phase != Phase::Settled || round.remaining_shares != 0 {
        return Err(ProgramError::InvalidArgument);
    }
    key(token_program, SPL_TOKEN_PROGRAM_ID)?;
    lifecycle::transfer_collateral(
        &RedemptionAccounts {
            vault,
            owner: manager,
            authority,
            trader,
            collateral,
            mint,
            destination,
        },
        vault.collateral_balance(collateral)?,
    )?;
    Ok(())
}
