use pinocchio::{
    account_info::AccountInfo,
    entrypoint,
    instruction::{Seed, Signer},
    program_error::ProgramError,
    pubkey::{find_program_address, Pubkey},
    sysvars::{clock::Clock, rent::Rent, Sysvar},
    ProgramResult,
};
use pinocchio_system::{
    instructions::{Allocate, Assign, Transfer},
    ID as SYSTEM_ID,
};

const VAULT_SIZE: usize = 1136;
const INITIAL_TOTAL: std::ops::Range<usize> = 1120..1128;
const OPENED_AT: std::ops::Range<usize> = 1128..1136;
const TRADE_END: usize = 900;
const FEE: std::ops::Range<usize> = 1108..1110;
const RETURN: std::ops::Range<usize> = 1118..1120;
const PRIVATE: usize = 900;
const MEMBERS: std::ops::Range<usize> = 901..1093;
entrypoint!(process);

fn process(program: &Pubkey, accounts: &[AccountInfo], data: &[u8]) -> ProgramResult {
    let invalid = ProgramError::InvalidInstructionData;
    let (&action, payload) = data.split_first().ok_or(invalid.clone())?;
    let accounts = &mut accounts.iter();
    let user = accounts.next().ok_or(ProgramError::NotEnoughAccountKeys)?;
    let vault = accounts.next().ok_or(ProgramError::NotEnoughAccountKeys)?;
    let system = accounts.next().ok_or(ProgramError::NotEnoughAccountKeys)?;
    if !user.is_signer() {
        return Err(ProgramError::MissingRequiredSignature);
    }
    if system.key() != &SYSTEM_ID
        || user.key() == vault.key()
        || !user.is_writable()
        || !vault.is_writable()
    {
        return Err(invalid);
    }

    if action == 0 {
        let (seed, rest) = payload.split_at_checked(8).ok_or(invalid.clone())?;
        let (&private, rest) = rest.split_first().ok_or(invalid.clone())?;
        let (settings, details) = rest.split_at_checked(10).ok_or(invalid.clone())?;
        // Preserve the existing instruction and account layout. The old cooldown bytes are reserved.
        if read_u16(&settings[8..]) > 1000 {
            return Err(invalid);
        }
        if private > 1 {
            return Err(invalid);
        }
        let seeds = &[b"vault", user.key().as_ref(), seed];
        let (address, bump) = find_program_address(seeds, program);
        if address != *vault.key() || details.is_empty() || details.len() > 460 {
            return Err(invalid);
        }
        create(
            user,
            vault,
            program,
            VAULT_SIZE,
            &[seeds[0], seeds[1], seeds[2], &[bump]],
        )?;
        let mut state = vault.try_borrow_mut_data()?;
        state[..32].copy_from_slice(user.key().as_ref());
        state[PRIVATE] = private;
        state[FEE].copy_from_slice(&settings[8..]);
        state[41..43].copy_from_slice(&(details.len() as u16).to_le_bytes());
        state[43..43 + details.len()].copy_from_slice(details);
        return Ok(());
    }
    if !vault.is_owned_by(program) || vault.data_len() != VAULT_SIZE {
        return Err(ProgramError::IncorrectProgramId);
    }
    let mut state = vault.try_borrow_mut_data()?;
    let total = read_amount(&state[33..41])?;
    match action {
        1 | 2 => {
            let settled = state[32] == 2;
            if state[32] == 1 || action == 1 && settled {
                return Err(invalid);
            }
            if action == 1
                && state[PRIVATE] == 1
                && &state[..32] != user.key().as_ref()
                && !state[MEMBERS]
                    .chunks_exact(32)
                    .any(|member| member == user.key().as_ref())
            {
                return Err(ProgramError::IllegalOwner);
            }
            let mut amount = read_amount(payload)?;
            let receipt = accounts.next().ok_or(ProgramError::NotEnoughAccountKeys)?;
            let (address, bump) = find_program_address(
                &[b"stake", vault.key().as_ref(), user.key().as_ref()],
                program,
            );
            if address != *receipt.key() {
                return Err(invalid);
            }
            if action == 1 && receipt.is_owned_by(&SYSTEM_ID) {
                create(
                    user,
                    receipt,
                    program,
                    8,
                    &[b"stake", vault.key().as_ref(), user.key().as_ref(), &[bump]],
                )?;
            }
            if !receipt.is_owned_by(program) || receipt.data_len() != 8 {
                return Err(ProgramError::IncorrectProgramId);
            }
            let mut stake = receipt.try_borrow_mut_data()?;
            let balance = read_amount(&stake)?;
            if settled {
                amount = balance;
            }
            if amount == 0 {
                return Err(invalid);
            }
            let (new_balance, new_total) = if action == 1 {
                let next = (balance.checked_add(amount), total.checked_add(amount));
                drop(state);
                Transfer {
                    from: user,
                    to: vault,
                    lamports: amount,
                }
                .invoke()?;
                state = vault.try_borrow_mut_data()?;
                next
            } else {
                let next = (balance.checked_sub(amount), total.checked_sub(amount));
                if next.0.is_none() || next.1.is_none() {
                    return Err(ProgramError::InsufficientFunds);
                }
                let payout = if settled {
                    let performance = i16::from_le_bytes(state[RETURN].try_into().unwrap());
                    let gross =
                        u128::from(amount) * (10_000 + i32::from(performance)) as u128 / 10_000;
                    let fee = gross * u128::from(read_u16(&state[FEE])) / 10_000;
                    u64::try_from(gross - fee).map_err(|_| ProgramError::ArithmeticOverflow)?
                } else {
                    amount
                };
                pay(vault, user, payout)?;
                next
            };
            stake.copy_from_slice(
                &new_balance
                    .ok_or(ProgramError::ArithmeticOverflow)?
                    .to_le_bytes(),
            );
            state[33..41].copy_from_slice(
                &new_total
                    .ok_or(ProgramError::ArithmeticOverflow)?
                    .to_le_bytes(),
            );
        }
        3 | 4 => {
            if state[..32] != *user.key() {
                return Err(ProgramError::IllegalOwner);
            }
            let start = 43 + u16::from_le_bytes([state[41], state[42]]) as usize;
            if action == 3 {
                if total == 0
                    || state[32] != 0
                    || payload.is_empty()
                    || payload.len() > (TRADE_END - start - 2) / 2
                {
                    return Err(invalid);
                }
                state[start..TRADE_END].fill(0);
                state[start..start + 2].copy_from_slice(&(payload.len() as u16).to_le_bytes());
                state[start + 2..start + 2 + payload.len()].copy_from_slice(payload);
                state[INITIAL_TOTAL].copy_from_slice(&total.to_le_bytes());
                let opened_at = Clock::get()?.unix_timestamp.max(0) as u64;
                state[OPENED_AT].copy_from_slice(&opened_at.to_le_bytes());
                state[32] = 1;
            } else {
                if state[32] != 1 || payload.len() < 3 {
                    return Err(invalid);
                }
                let performance = i16::from_le_bytes(payload[..2].try_into().unwrap());
                if !(-10_000..=10_000).contains(&performance) {
                    return Err(invalid);
                }
                let profits = u128::from(total) * u128::from(performance.max(0) as u16) / 10_000;
                let margin = vault
                    .lamports()
                    .saturating_sub(Rent::get()?.minimum_balance(VAULT_SIZE))
                    .saturating_sub(total);
                if profits > u128::from(margin) {
                    return Err(ProgramError::Custom(2));
                }
                state[RETURN].copy_from_slice(&performance.to_le_bytes());
                let payload = &payload[2..];
                let end = start + 2 + u16::from_le_bytes([state[start], state[start + 1]]) as usize;
                if payload.len() > TRADE_END - end {
                    return Err(invalid);
                }
                state[end..end + payload.len()].copy_from_slice(payload);
                state[32] = 2;
            }
        }
        5 => {
            if state[PRIVATE] != 1 || &state[..32] != user.key().as_ref() {
                return Err(ProgramError::IllegalOwner);
            }
            if payload.len() != 32 || payload == [0; 32] {
                return Err(invalid);
            }
            if state[MEMBERS]
                .chunks_exact(32)
                .any(|member| member == payload)
            {
                return Ok(());
            }
            let slot = state[MEMBERS]
                .chunks_exact_mut(32)
                .find(|member| *member == [0; 32])
                .ok_or(ProgramError::AccountDataTooSmall)?;
            slot.copy_from_slice(payload);
        }
        6 => {
            if &state[..32] != user.key().as_ref()
                || total != 0
                || state[32] == 1
                || !payload.is_empty()
            {
                return Err(invalid);
            }
            let surplus = vault
                .lamports()
                .saturating_sub(Rent::get()?.minimum_balance(VAULT_SIZE));
            pay(vault, user, surplus)?;
        }
        7 => {
            if &state[..32] != user.key().as_ref() {
                return Err(ProgramError::IllegalOwner);
            }
            let (length, body) = payload.split_at_checked(2).ok_or(invalid.clone())?;
            let length = read_u16(length) as usize;
            let (details, entry) = body.split_at_checked(length).ok_or(invalid.clone())?;
            let start = 43 + length;
            if length == 0
                || length > 460
                || entry.len() > (TRADE_END - start - 2) / 2
                || !matches!(state[32], 0 | 1)
                || (state[32] == 1) == entry.is_empty()
            {
                return Err(invalid);
            }
            state[41..TRADE_END].fill(0);
            state[41..43].copy_from_slice(&(length as u16).to_le_bytes());
            state[43..start].copy_from_slice(details);
            state[start..start + 2].copy_from_slice(&(entry.len() as u16).to_le_bytes());
            state[start + 2..start + 2 + entry.len()].copy_from_slice(entry);
        }
        _ => return Err(invalid),
    }
    Ok(())
}

fn pay(vault: &AccountInfo, user: &AccountInfo, amount: u64) -> ProgramResult {
    let remaining = vault
        .lamports()
        .checked_sub(amount)
        .ok_or(ProgramError::InsufficientFunds)?;
    if remaining < Rent::get()?.minimum_balance(VAULT_SIZE) {
        return Err(ProgramError::InsufficientFunds);
    }
    let balance = user
        .lamports()
        .checked_add(amount)
        .ok_or(ProgramError::ArithmeticOverflow)?;
    *vault.try_borrow_mut_lamports()? = remaining;
    *user.try_borrow_mut_lamports()? = balance;
    Ok(())
}

fn read_u16(data: &[u8]) -> u16 {
    u16::from_le_bytes(data.try_into().unwrap())
}

fn read_amount(data: &[u8]) -> Result<u64, ProgramError> {
    Ok(u64::from_le_bytes(
        data.try_into()
            .map_err(|_| ProgramError::InvalidInstructionData)?,
    ))
}

fn create(
    payer: &AccountInfo,
    target: &AccountInfo,
    owner: &Pubkey,
    size: usize,
    seeds: &[&[u8]],
) -> ProgramResult {
    if !target.is_writable() || !target.is_owned_by(&SYSTEM_ID) || target.data_len() != 0 {
        return Err(ProgramError::AccountAlreadyInitialized);
    }
    let top_up = Rent::get()?
        .minimum_balance(size)
        .saturating_sub(target.lamports());
    if top_up > 0 {
        Transfer {
            from: payer,
            to: target,
            lamports: top_up,
        }
        .invoke()?;
    }
    let seeds = [
        Seed::from(seeds[0]),
        Seed::from(seeds[1]),
        Seed::from(seeds[2]),
        Seed::from(seeds[3]),
    ];
    let signers = [Signer::from(&seeds)];
    Allocate {
        account: target,
        space: size as u64,
    }
    .invoke_signed(&signers)?;
    Assign {
        account: target,
        owner,
    }
    .invoke_signed(&signers)
}
