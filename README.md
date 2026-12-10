# Poolside

**Pool your funds. Pick your side.**

Follow [@PoolsidePerps on X](https://x.com/PoolsidePerps).

Poolside is a shared trading vault built on Solana. A manager picks a basket of long and short positions, participants add funds, and the vault distributes the final balance based on each participant's share. The hackathon demo runs on devnet with test SOL and simulated trades priced from Phoenix. The separate mainnet contract is designed to execute real Phoenix trades.

| | Devnet demo | Mainnet integration |
| --- | --- | --- |
| User funds | Test SOL | USDC planned. The current contract accepts Phoenix's canonical token. |
| Execution | Simulated using Phoenix's live order book | Phoenix orders submitted through Rise |
| Settlement | Estimated return submitted by the manager | Collateral actually returned to the vault |
| Status | Deployed and tested with two wallets | Builds, with funding and refund tests passing locally. Full live trade flow and frontend wiring remain open. |

## Run the deployed devnet demo

Use Node.js 20.19+ or 22.12+ and a Wallet Standard wallet that supports Solana devnet.

```sh
git clone https://github.com/apevesting/Poolside.git
cd Poolside
npm ci
cp .env.example .env.local
npm run dev
```

Open the URL Vite prints. The example environment points to the [deployed devnet program](https://explorer.solana.com/address/2MFPb2625NbMZZn2e4HjCkY8R86WpXrWeTuP27P5KMuH?cluster=devnet). Use the [Solana faucet](https://faucet.solana.com/) to fund both demo wallets.

### Try a deposit first

Open **How it works → Open Deposit Here**, or select **Deposit Here** from **Pools**. The public test pool holds an equally weighted long basket of BTC, SPY, SPCX (SpaceX), and ANT. Connect a devnet wallet, enter an amount, and sign the deposit. While the pool is accepting deposits, you can withdraw your test SOL. Use a fresh pool for the full trading and settlement walkthrough so this one remains available for deposits.

The directory shows each pool's status and paper return. Pool details show basket allocations, balances, and Phoenix candlestick charts for each market. Choose **1H**, **24H**, or **7D** to inspect recent price action.

Managers control the basket and settlement timing. Only the wallet that owns a deposit can withdraw its share. Basket returns can change the amount that wallet receives. Managers can collect remaining fees or reserve only after participant claims are cleared.

### Run a full round

1. **Create a vault.** Pick up to eight Phoenix markets, choose long or short for each, and set the withdrawal fee. Choose public to list it in the directory or private to restrict deposits to invited wallets.
2. **Pool test SOL.** Share the vault link with a second wallet. Each participant signs their own deposit. In a private vault, the manager must invite the second wallet first.
3. **Open the basket.** The app samples Phoenix's best ask for longs and best bid for shorts. The devnet transaction records estimated entry prices, the starting pool balance, and the opening time. Deposits close when the basket opens.
4. **Close and settle.** The app estimates exits using the opposite side of the order book. The manager submits the simulated return. If it is positive, use **Fund payouts** to add test SOL to the payout reserve before closing.
5. **Redeem.** Once the pool settles, each participant selects **Withdraw settlement**. The contract pays the deposit adjusted for the simulated return and configured fee. The app links to each transaction on Solana Explorer.

Allocations start evenly split and can be changed in whole percentages totaling 100%. Only the manager can edit an unsettled basket. Rebalancing a live paper basket carries its cumulative return forward and locks new entry prices. Returns are capped at ±100%.

While deposits are open, the pool shows an indicative paper return using Phoenix prices. New baskets save the creation quotes when available. Existing baskets without saved prices preview from the first quote in the current session. Starting the round locks execution-side quotes and begins the return used for settlement.

## Deploy your own devnet program

Use a funded devnet CLI keypair, a current Agave CLI, and a `cargo-build-sbf` version that supports `--arch v3`.

```sh
./scripts/deploy-devnet.sh /path/to/devnet-keypair.json
npm run build
```

Without a keypair path, the script creates or uses `.devnet/payer.json` and prints its public address so you can fund it. It saves the deployed program ID in `.env.local`. Restart Vite after deployment. To host the demo, publish `dist/` or set `VITE_VAULT_PROGRAM_ID` in your host's build settings before running `npm run build`. Share the hosted URL so invite links open for other users.

For Railway, set `VITE_VAULT_PROGRAM_ID` and `VITE_SOLANA_RPC` on the service and rebuild. Vite puts browser configuration into the public bundle. The program address and public RPC URL are safe to share. Keep wallet keypairs, private RPC credentials, and seed phrases out of `VITE_*` and outside the repository. Production assets are minified and ship without source maps.

## Mainnet process

Poolside's planned mainnet deposits and withdrawals use **USDC**. Phoenix converts USDC to its canonical collateral token through Ember and converts it back on withdrawal. Poolside's mainnet contract operates in the canonical token. Experimental atomic conversion builders are present, but the wallet experience and end-to-end Ember testing remain unfinished. [Phoenix collateral documentation](https://docs.phoenix.trade/sdk/collateral.md)

### How a basket and its accounts fit together

Each pool has one Poolside vault and one Phoenix trader account controlled by the vault's program-derived authority. The manager chooses up to eight different markets and a long or short direction and size for each. The vault stores that basket, and the manager sends a separate order for each market to the same Phoenix trader. Phoenix tracks the resulting positions; the basket is not a separate wallet for each market.

Each participant uses their own wallet and has a separate Poolside receipt recording their shares. Deposits go into the pool's shared collateral account, not into a separate trading account for each participant. After the positions are closed and the pool settles, each participant claims their share with their own wallet.

Each devnet basket entry has a leverage picker based on Phoenix market limits. The paper return uses the chosen leverage, with the demo settlement still capped at a 100% gain or loss. The mainnet contract multiplies each allocation by its chosen leverage, uses Phoenix’s mark price to round down to whole lots, and checks Phoenix’s leverage limit for that order size. Actual fills and later price moves can change the split. This sizing has not yet been tested against live Phoenix orders. Live rebalancing is not implemented in the mainnet contract.

### USDC integration still needed

The current site only supports the devnet demo and cannot accept mainnet USDC. The experimental builders assemble the participant-signed conversion and vault instructions in one transaction. They still need integration with the wallet, verified Phoenix configuration and end-to-end testing, including failed conversions and Phoenix's withdrawal queue, before enabling real funds. Phoenix's full deposit and withdrawal helpers target a trader controlled by the signing authority, so they cannot simply be used as the pool flow: the pool's Phoenix authority is controlled by the program.

The [mainnet instruction guide](program/mainnet/README.md) documents the separate Pinocchio program and its transaction accounts. The intended flow is:

1. **Initialize and fund.** Create a vault, configure the basket, fee, cooldown, and visibility, and create the vault's collateral token account. Depositors receive shares for the collateral they contribute. Funding-phase refunds return a participant's own uncommitted collateral.
2. **Register and activate.** Register a Phoenix trader for the vault's program-derived authority. Phoenix-authorized activation is a separate transaction. The vault verifies readiness before entering the trading phase.
3. **Open and close positions.** Move collateral into Phoenix and use Rise to send price-bounded orders. During closing, orders can only reduce positions. Actual fills determine the position and execution price.
4. **Return collateral and settle.** Withdraw collateral from Phoenix. Settlement checks the trader, active position data, and withdrawal queue. The vault snapshots returned collateral and starts the cooldown after the exit is clear.
5. **Redeem and collect fees.** Participants claim against the settled balance based on their original shares. Claims clear the receipt's shares. The manager can collect the remaining fees after all shares are redeemed.

The contract builds and the local Phoenix fixture tests cover private vault creation, invites, deposit authorization, deposits, and funding refunds. Unit tests cover payouts and cooldowns. Before a mainnet launch, finish frontend wiring and Phoenix-authorized activation, then verify opening, closing, queued withdrawals, settlement, and redemption in one fixture run.

## Demo video outline

Record one short pitch and screen demo. Start with the idea in one sentence: friends can pool funds and run a shared long/short basket. Then show a manager building a basket, a second wallet depositing, live Phoenix prices and the paper return, and the settlement withdrawal. Open one Solana Explorer receipt to show the devnet transaction. End with what the mainnet integration still needs.

## Reproduce the checks

```sh
npm run build
cargo build-sbf --manifest-path program/mainnet/Cargo.toml
scripts/fetch-phoenix-fixtures.sh
cargo test --manifest-path program/mainnet/Cargo.toml
```

For a local simulation test, build the devnet program with `cargo build-sbf --manifest-path program/Cargo.toml` and use an Agave validator compatible with the artifact you built. Start the validator in one terminal and run the smoke test in another:

```sh
COPYFILE_DISABLE=1 solana-test-validator --ledger /tmp/poolside-test \
  --bpf-program "$(solana-keygen pubkey program/target/deploy/perp_potluck-keypair.json)" \
  program/target/deploy/perp_potluck.so --rpc-port 18899

# In a second terminal
node scripts/smoke.mjs
```

The smoke test checks two-wallet funding and redemption, private access, fee handling, manager-only rebalancing, saved entry prices, and immediate redemption after settlement. Both programs use [Pinocchio](https://github.com/anza-xyz/pinocchio). See [Phoenix's on-chain integration guide](https://docs.phoenix.trade/sdk/on-chain-programs.md) for Rise account and instruction details.

[MIT license](LICENSE)
