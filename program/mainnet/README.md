# Mainnet Pinocchio program

Build with `cargo build-sbf --manifest-path program/mainnet/Cargo.toml`. This is a separate program from the devnet simulation. Every instruction requires the production Phoenix global configuration, and the program verifies its address and owner.

The mainnet client uses USDC for deposits, funding refunds, and settlement claims. The program holds the exchange's canonical collateral in the vault authority's SPL token account. The authority is derived from `["phoenix-vault", vault]`. The depositor receipt is derived from `["phoenix-receipt", vault, owner]`. The trader is Phoenix’s default (0, 0) trader for the vault authority. The Poolside program signs Phoenix collateral transfers for that trader. Participants sign their own vault transactions.

Experimental client builders in [mainnet-usdc.js](../../src/mainnet-usdc.js) assemble atomic USDC-to-Ember-to-vault deposits and vault-to-Ember-to-USDC funding refunds or settled claims. `submitUsdcTransaction` checks the mainnet chain, Phoenix configuration owner and program executable, then asks the participant's wallet to sign and pay for one transaction. Settled claims require the exact payout in base units; a stale amount fails on-chain before conversion. The local fixture tests equivalent Ember deposit and funding-refund sequences, including rollback after a failure. It does not execute the JavaScript builders or cover settled claims. The helper is not connected to the site; do not use with real funds.

Each instruction begins with a one-byte tag. Its account prefix is the actor signer, writable program-owned vault account, and Phoenix global config. During initialization, the new vault account also signs. Numeric data is little-endian. Phoenix program, log authority, and the dynamic trader accounts come from Rise's production account definitions.

| Tag | Action | Payload | Accounts following the prefix |
| --- | --- | --- | --- |
| 0 | Initialize | Borsh: cooldown seconds u32, fee bps u16, market vector and private bool. Each market has order book key, spline key, short bool, max base lots u64, and allocation basis points u16. Optionally append one leverage u8 per market after the private bool. Omit these bytes for 1x on every market. Allocations must be positive and total 10,000 (100%). | None. Allocate a zeroed program-owned account of at least 1024 bytes in the same transaction. |
| 1 | Fund | Amount u64 in token base units | Receipt, source ATA, vault ATA, mint, SPL Token program, System program |
| 2 | Register trader | None | Phoenix, log authority, vault authority, trader, System program |
| 3 | Start trading | None | Phoenix trader account, which must be activated |
| 4 | Send pool collateral to Phoenix | GTI count u8, ATB count u8 | Phoenix, log authority, vault authority, trader, vault ATA, global collateral vault, SPL Token program, GTI accounts, ATB accounts |
| 5 | Trade | Market index u8, limit ticks u64, base lots u64, GTI count u8, ATB count u8 | Phoenix, log authority, vault authority, trader, perp asset map, order book, spline, GTI accounts, ATB accounts |
| 6 | Start closing | None | None |
| 7 | Withdraw from Phoenix | Amount u64, GTI count u8, ATB count u8 | Phoenix, log authority, vault authority, trader, perp asset map, vault ATA, global collateral vault, SPL Token program, withdrawal queue, GTI accounts, ATB accounts |
| 8 | Settle | GTI count u8, ATB count u8 | Trader, withdrawal queue, vault ATA, GTI accounts, ATB accounts |
| 9 | Redeem | None | Receipt, vault authority, trader, vault ATA, mint, owner's ATA, SPL Token program |
| 10 | Invite to private vault | Member wallet key, 32 bytes | None. The manager can invite up to six wallets during funding. |
| 11 | Refund during funding | Amount u64 | Receipt, vault authority, trader address, vault ATA, mint, owner's ATA, SPL Token program |
| 12 | Collect remaining fees | None | Vault authority, trader address, vault ATA, mint, manager's ATA, SPL Token program |
| 13 | Redeem exact amount | Expected payout u64 | Same as tag 9; fails if the actual payout differs or is zero. |

Opening requires the configured size to fill in full at or within the supplied price bound. Closing uses reduce-only orders and allows smaller chunks. Settlement checks the canonical trader index and active trader buffers for remaining positions or collateral and checks the withdrawal queue. The complete Phoenix exit flow still needs fixture testing. Each depositor redeems once using the final vault balance, the original total shares, and the configured cooldown and fee.

Opening sizes use each target percentage of the original pooled collateral multiplied by the chosen leverage, divided by Phoenix's current mark price and rounded down to whole base lots. The program checks the requested multiplier against Phoenix's current leverage limit for that size. The `buildMainnetPoolCreation` builder funds and allocates a vault account and initializes it in one transaction signed by the manager and the new vault keypair. Separate initialization is available through `buildMainnetPoolInit`. The shared Phoenix trader can open positions in markets that support cross margin. The mark must be at most 150 slots old, the order's price limit must be within 5% of the mark, and the result must not exceed the configured maximum lots. These are opening targets, not guarantees of exact execution value: fills, rounding, fees and subsequent price changes affect the actual split. A calculated zero-lot position cannot open. The program records the opened size for closing. This flow has not yet been tested against live Phoenix orders.

Deployment is pending. The current site targets devnet. Before enabling mainnet, complete the frontend integration, Phoenix delegated activation and cleanup, public/private parity, and a full Phoenix fixture run. Include no-liquidity opens, partial liquidation, queued withdrawals, and duplicate claims.

Phoenix delegated activation still requires an external Phoenix-authorized transaction. The start-trading instruction checks that the canonical trader is ready. The manager can submit reduce-only close orders, but automatic position cleanup and the cold-trader transition still need fixture verification.

## Run local tests

The Phoenix fixture test loads public Phoenix, Ember, Flight and Hawkeye binaries from `.devnet/phoenix-fixtures/`. Get them with `scripts/fetch-phoenix-fixtures.sh`, then run `cargo build-sbf --manifest-path program/mainnet/Cargo.toml` and `cargo test --manifest-path program/mainnet/Cargo.toml`. The integration test covers private vault creation, invite authorization, USDC conversion and funding refunds against the local Phoenix configuration. It does not yet exercise real Phoenix order placement or settlement.
