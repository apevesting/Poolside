#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
payer="${1:-.devnet/payer.json}"
solana_cli="${SOLANA_CLI:-solana}"
if [[ ! -f "$payer" ]]; then
  mkdir -p "$(dirname "$payer")"
  solana-keygen new --no-bip39-passphrase --silent --outfile "$payer"
fi
payer_address="$(solana-keygen pubkey "$payer")"
balance="$("$solana_cli" balance --url devnet --keypair "$payer")"
printf 'Deploy wallet: %s (%s)\n' "$payer_address" "$balance"
if [[ "$balance" == "0 SOL" ]]; then
  printf 'Fund this wallet with devnet SOL at https://faucet.solana.com/ and run this script again.\n' >&2
  exit 1
fi
cargo build-sbf --arch v3 --manifest-path program/Cargo.toml
program_key=program/target/deploy/perp_potluck-keypair.json
"$solana_cli" program deploy --url devnet --keypair "$payer" --program-id "$program_key" program/target/deploy/perp_potluck.so
program_id="$(solana-keygen pubkey "$program_key")"
printf 'VITE_VAULT_PROGRAM_ID=%s\n' "$program_id" > .env.local
"$solana_cli" program show --url devnet "$program_id"
printf 'Deployed %s. Restart Vite and rebuild for hosting.\n' "$program_id"
printf 'VITE_VAULT_PROGRAM_ID=%s\n' "$program_id"
