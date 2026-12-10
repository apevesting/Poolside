use phoenix_rise_ix::{
    constants::get_ember_state_address,
    ember_deposit::{create_ember_deposit_ix, EmberDepositParams},
    ember_withdraw::{create_ember_withdraw_ix, EmberWithdrawParams},
};
use phoenix_rise_litesvm_test::{SdkLocalnetContext, SdkLocalnetProgram, SdkLocalnetProgramPaths};
use solana_account::Account;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;
use std::path::PathBuf;

#[test]
fn private_vault_invites_and_funding_rules_run_with_phoenix() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.devnet/phoenix-fixtures");
    let paths = SdkLocalnetProgramPaths {
        phoenix_eternal: root.join("phoenix_eternal.so"),
        ember: root.join("phoenix_ember_program.so"),
        hawkeye: Some(root.join("hawkeye.so")),
        flight: Some(root.join("flight.so")),
        flicker: None,
    };
    let program = Pubkey::new_unique();
    let binary =
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/deploy/perp_potluck_phoenix.so");
    let mut context = SdkLocalnetContext::builder(paths)
        .extra_program(SdkLocalnetProgram::new(program, binary))
        .build()
        .expect("Initialize Phoenix test exchange");
    let manager = context.actor("taker0");
    let stranger = context.actor("taker1");
    let manager_key: Pubkey = manager.pubkey.parse().unwrap();
    let stranger_key: Pubkey = stranger.pubkey.parse().unwrap();
    let vault = context.actor_pubkey("orderbookTrader");
    let config: Pubkey = context.fixture.addresses.global_config.parse().unwrap();
    context
        .svm
        .set_account(
            vault,
            Account {
                lamports: 10_000_000,
                data: vec![0; 1024],
                owner: program,
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();
    let prefix = |actor: Pubkey| {
        vec![
            AccountMeta::new(actor, true),
            AccountMeta::new(vault, false),
            AccountMeta::new_readonly(config, false),
        ]
    };
    let market = &context.fixture.markets[0];
    let book: Pubkey = market.orderbook.parse().unwrap();
    let spline: Pubkey = market.spline.parse().unwrap();
    let mut init = vec![0];
    init.extend_from_slice(&0u32.to_le_bytes());
    init.extend_from_slice(&0u16.to_le_bytes());
    init.extend_from_slice(&1u32.to_le_bytes());
    init.extend_from_slice(book.as_ref());
    init.extend_from_slice(spline.as_ref());
    init.push(0);
    init.extend_from_slice(&1u64.to_le_bytes());
    init.extend_from_slice(&10_000u16.to_le_bytes());
    init.push(1);
    let mut init_accounts = prefix(manager_key);
    init_accounts[1].is_signer = true;
    assert!(context
        .try_send_instructions_with_metadata(
            vec![Instruction {
                program_id: program,
                accounts: init_accounts.clone(),
                data: [init.as_slice(), &[0]].concat(),
            }],
            &manager.seed,
        )
        .is_err());
    init.push(2);
    context.send_instructions(
        vec![Instruction {
            program_id: program,
            accounts: init_accounts,
            data: init,
        }],
        &manager.seed,
        "create vault",
    );
    let invite = |actor, member: Pubkey| Instruction {
        program_id: program,
        accounts: prefix(actor),
        data: [vec![10], member.to_bytes().to_vec()].concat(),
    };
    assert!(context
        .try_send_instructions_with_metadata(
            vec![invite(stranger_key, stranger_key)],
            &stranger.seed
        )
        .is_err());

    let exchange_data = context.account_data(&config);
    let exchange =
        phoenix_rise_accounts::global_config::GlobalConfig::try_from_account_bytes(&exchange_data)
            .unwrap();
    let mint = Pubkey::new_from_array(exchange.canonical_token_mint_key());
    let (authority, _) =
        Pubkey::find_program_address(&[b"phoenix-vault", vault.as_ref()], &program);
    let trader = phoenix_rise_ix::constants::get_trader_address(&authority, 0, 0);
    let vault_ata =
        phoenix_rise_ix::constants::get_associated_token_address(&authority, &mint).unwrap();
    let depositor_ata =
        phoenix_rise_ix::constants::get_associated_token_address(&stranger_key, &mint).unwrap();
    let token_program = phoenix_rise_ix::constants::SPL_TOKEN_PROGRAM_ID;
    let mut token_data = vec![0u8; 165];
    token_data[..32].copy_from_slice(mint.as_ref());
    token_data[32..64].copy_from_slice(authority.as_ref());
    token_data[108] = 1;
    context
        .svm
        .set_account(
            vault_ata,
            Account {
                lamports: 2_039_280,
                data: token_data,
                owner: token_program,
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();
    let mut source_data = vec![0u8; 165];
    source_data[..32].copy_from_slice(mint.as_ref());
    source_data[32..64].copy_from_slice(stranger_key.as_ref());
    source_data[64..72].copy_from_slice(&0u64.to_le_bytes());
    source_data[108] = 1;
    context
        .svm
        .set_account(
            depositor_ata,
            Account {
                lamports: 2_039_280,
                data: source_data,
                owner: token_program,
                executable: false,
                rent_epoch: 0,
            },
        )
        .unwrap();
    let (receipt, _) = Pubkey::find_program_address(
        &[b"phoenix-receipt", vault.as_ref(), stranger_key.as_ref()],
        &program,
    );
    let mut fund_accounts = prefix(stranger_key);
    fund_accounts.extend([
        AccountMeta::new(receipt, false),
        AccountMeta::new(depositor_ata, false),
        AccountMeta::new(vault_ata, false),
        AccountMeta::new_readonly(mint, false),
        AccountMeta::new_readonly(token_program, false),
        AccountMeta::new_readonly(Pubkey::default(), false),
    ]);
    let deposit = Instruction {
        program_id: program,
        accounts: fund_accounts,
        data: [vec![1], 5000u64.to_le_bytes().to_vec()].concat(),
    };
    let usdc_mint = context.fake_usdc_mint();
    let usdc_ata: Pubkey = stranger.fake_usdc_token_account.parse().unwrap();
    let mut usdc_account = context.svm.get_account(&usdc_ata).unwrap();
    usdc_account.data[64..72].copy_from_slice(&10_000u64.to_le_bytes());
    context.svm.set_account(usdc_ata, usdc_account).unwrap();
    let initial_usdc = context.token_amount(&usdc_ata);
    let convert_deposit: Instruction = create_ember_deposit_ix(
        EmberDepositParams::builder()
            .trader(stranger_key)
            .usdc_mint(usdc_mint)
            .canonical_mint(mint)
            .trader_usdc_account(usdc_ata)
            .trader_phoenix_account(depositor_ata)
            .amount(5000)
            .build()
            .unwrap(),
    )
    .unwrap()
    .into();
    assert!(context
        .try_send_instructions_with_metadata(
            vec![convert_deposit.clone(), deposit.clone()],
            &stranger.seed
        )
        .is_err());
    assert_eq!(context.token_amount(&usdc_ata), initial_usdc);
    assert_eq!(context.token_amount(&depositor_ata), 0);
    context.send_instructions(
        vec![invite(manager_key, stranger_key)],
        &manager.seed,
        "invite member",
    );
    context.send_instructions(
        vec![convert_deposit, deposit],
        &stranger.seed,
        "USDC conversion and deposit",
    );
    assert_eq!(context.token_amount(&vault_ata), 5000);
    assert_eq!(context.token_amount(&usdc_ata), initial_usdc - 5000);
    let mut refund_accounts = prefix(stranger_key);
    refund_accounts.extend([
        AccountMeta::new(receipt, false),
        AccountMeta::new_readonly(authority, false),
        AccountMeta::new_readonly(trader, false),
        AccountMeta::new(vault_ata, false),
        AccountMeta::new_readonly(mint, false),
        AccountMeta::new(depositor_ata, false),
        AccountMeta::new_readonly(token_program, false),
    ]);
    let refund = |amount: u64| Instruction {
        program_id: program,
        accounts: refund_accounts.clone(),
        data: [vec![11], amount.to_le_bytes().to_vec()].concat(),
    };
    let mut manager_refund = refund(1000);
    manager_refund.accounts[0] = AccountMeta::new(manager_key, true);
    assert!(context
        .try_send_instructions_with_metadata(vec![manager_refund], &manager.seed)
        .is_err());
    let collect = Instruction {
        program_id: program,
        accounts: [prefix(manager_key), refund_accounts[4..].to_vec()].concat(),
        data: vec![12],
    };
    assert!(context
        .try_send_instructions_with_metadata(vec![collect], &manager.seed)
        .is_err());
    assert_eq!(context.token_amount(&vault_ata), 5000);
    assert!(context
        .try_send_instructions_with_metadata(vec![refund(5001)], &stranger.seed)
        .is_err());
    let ember_state = get_ember_state_address().unwrap();
    let approve = Instruction {
        program_id: token_program,
        accounts: vec![
            AccountMeta::new(depositor_ata, false),
            AccountMeta::new_readonly(ember_state, false),
            AccountMeta::new_readonly(stranger_key, true),
        ],
        data: [vec![4], 3000u64.to_le_bytes().to_vec()].concat(),
    };
    let convert_withdraw: Instruction = create_ember_withdraw_ix(
        EmberWithdrawParams::builder()
            .trader(stranger_key)
            .usdc_mint(usdc_mint)
            .canonical_mint(mint)
            .trader_usdc_account(usdc_ata)
            .trader_phoenix_account(depositor_ata)
            .amount(Some(3000))
            .build()
            .unwrap(),
    )
    .unwrap()
    .into();
    let mut failing_conversion = convert_withdraw.clone();
    failing_conversion.data[0] ^= 0xff;
    assert!(context
        .try_send_instructions_with_metadata(
            vec![refund(3000), approve.clone(), failing_conversion],
            &stranger.seed,
        )
        .is_err());
    assert_eq!(context.token_amount(&vault_ata), 5000);
    assert_eq!(context.token_amount(&depositor_ata), 0);
    assert_eq!(context.token_amount(&usdc_ata), initial_usdc - 5000);
    context.send_instructions(
        vec![refund(3000), approve, convert_withdraw],
        &stranger.seed,
        "refund and USDC conversion",
    );
    assert_eq!(context.token_amount(&vault_ata), 2000);
    assert_eq!(context.token_amount(&depositor_ata), 0);
    assert_eq!(context.token_amount(&usdc_ata), initial_usdc - 2000);
    let state = context.account_data(&vault);
    assert!(state
        .windows(32)
        .any(|window| window == stranger_key.as_ref()));
}
