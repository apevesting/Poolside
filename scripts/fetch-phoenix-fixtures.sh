#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .devnet/phoenix-fixtures
rpc=https://api.mainnet-beta.solana.com
solana program dump --url "$rpc" EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih .devnet/phoenix-fixtures/phoenix_eternal.so
solana program dump --url "$rpc" EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy .devnet/phoenix-fixtures/phoenix_ember_program.so
solana program dump --url "$rpc" F1ightu9cujFYo34k9CabifLrJT8qzfDVM2Q7BqhJn2W .devnet/phoenix-fixtures/flight.so
solana program dump --url "$rpc" RiSeVw3ZjNfsaXPRb4mgaqYaEEt41pNNJoDvVh7pgQj .devnet/phoenix-fixtures/hawkeye.so
