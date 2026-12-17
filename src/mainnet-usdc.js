// Transaction builders for the experimental mainnet vault. Amounts use token base units.
import {Buffer} from 'buffer';
import {PublicKey, SystemProgram, Transaction, TransactionInstruction} from '@solana/web3.js';
import {SOLANA_MAINNET_CHAIN} from '@solana/wallet-standard-chains';
import {SolanaSignTransaction, SolanaSignAndSendTransaction} from '@solana/wallet-standard-features';
import bs58 from 'bs58';
import {TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createApproveInstruction, createRevokeInstruction} from '@solana/spl-token';

const PHOENIX = new PublicKey('EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih');
const CONFIG = new PublicKey('2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ');
const EMBER = new PublicKey('EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy');
const USDC = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
const CANONICAL = new PublicKey('PhUsd11YkbjSaWjFncfAAmatntsjx3MgDR9B6g1ks3A');
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
const emberState = PublicKey.findProgramAddressSync([PHOENIX.toBuffer(), Buffer.from('state')], EMBER)[0];
const emberVault = PublicKey.findProgramAddressSync([PHOENIX.toBuffer(), Buffer.from('vault')], EMBER)[0];
const meta = (pubkey, isWritable = false, isSigner = false) => ({pubkey, isWritable, isSigner});
function amountBytes(amount) {
  if (typeof amount !== 'bigint' || amount <= 0n || amount > 0xffffffffffffffffn) throw new Error('Amount must be a positive u64 in base units.');
  const data = Buffer.alloc(8); data.writeBigUInt64LE(amount); return data;
}
function accounts({programId, vault, owner, canonicalMint}) {
  for (const key of [programId, vault, owner, canonicalMint]) if (!(key instanceof PublicKey)) throw new Error('Expected PublicKey accounts.');
  const authority = PublicKey.findProgramAddressSync([Buffer.from('phoenix-vault'), vault.toBuffer()], programId)[0];
  const receipt = PublicKey.findProgramAddressSync([Buffer.from('phoenix-receipt'), vault.toBuffer(), owner.toBuffer()], programId)[0];
  const trader = PublicKey.findProgramAddressSync([Buffer.from('trader'), authority.toBuffer(), Buffer.from([0, 0])], PHOENIX)[0];
  return {programId, vault, owner, canonicalMint, authority, receipt, trader,
    usdc: getAssociatedTokenAddressSync(USDC, owner),
    userToken: getAssociatedTokenAddressSync(canonicalMint, owner),
    vaultToken: getAssociatedTokenAddressSync(canonicalMint, authority, true)};
}
function createAta(a, mint, owner) {
  return createAssociatedTokenAccountIdempotentInstruction(a.owner, getAssociatedTokenAddressSync(mint, owner, true), owner, mint);
}
function ember(a, kind, amount) {
  const tag = Buffer.from(kind === 'deposit' ? 'f223c68952e1f2b6' : 'b712469c946da122', 'hex');
  const data = kind === 'deposit' ? Buffer.concat([tag, amountBytes(amount)]) : Buffer.concat([tag, Buffer.from([1]), amountBytes(amount)]);
  return new TransactionInstruction({programId: EMBER, data, keys: [meta(a.owner, false, true), meta(emberState), meta(USDC), meta(a.canonicalMint, true), meta(a.usdc, true), meta(a.userToken, true), meta(emberVault, true), meta(TOKEN_PROGRAM_ID)]});
}
function pool(a, tag, amount) {
  const prefix = [meta(a.owner, true, true), meta(a.vault, true), meta(CONFIG)];
  const rest = tag === 1
    ? [meta(a.receipt, true), meta(a.userToken, true), meta(a.vaultToken, true), meta(a.canonicalMint), meta(TOKEN_PROGRAM_ID), meta(SystemProgram.programId)]
    : [meta(a.receipt, true), meta(a.authority), meta(a.trader), meta(a.vaultToken, true), meta(a.canonicalMint), meta(a.userToken, true), meta(TOKEN_PROGRAM_ID)];
  return new TransactionInstruction({programId:a.programId, keys:[...prefix,...rest], data:Buffer.concat([Buffer.from([tag]), amountBytes(amount)])});
}

// Send each returned array as ONE atomic transaction, signed and paid for by owner.
// canonicalMint must be obtained from the verified production Phoenix config.
export function buildMainnetPoolInit({programId, vault, owner, markets, isPrivate = false, cooldown = 0, feeBps = 0}) {
  if (!Number.isInteger(cooldown) || cooldown < 0 || cooldown > 30 * 86400
      || !Number.isInteger(feeBps) || feeBps < 0 || feeBps > 1000) {
    throw new Error('Invalid cooldown or withdrawal fee.');
  }
  if (!markets.length || markets.length > 8
      || !markets.every(({allocationBps}) => Number.isInteger(allocationBps) && allocationBps > 0)
      || markets.reduce((total, {allocationBps}) => total + allocationBps, 0) !== 10000) {
    throw new Error('Choose up to eight markets with allocations totaling 100%.');
  }
  const header = Buffer.alloc(11);
  header.writeUInt32LE(cooldown, 1);
  header.writeUInt16LE(feeBps, 5);
  header.writeUInt32LE(markets.length, 7);
  const legs = markets.map(({orderbook, spline, short, maxLots, allocationBps}) => {
    const allocation = Buffer.alloc(2);
    allocation.writeUInt16LE(allocationBps);
    return Buffer.concat([orderbook.toBuffer(), spline.toBuffer(), Buffer.from([short ? 1 : 0]), amountBytes(maxLots), allocation]);
  });
  const multipliers = markets.map(({leverage = 1}) => leverage);
  if (!multipliers.every(value => Number.isInteger(value) && value >= 1 && value <= 255)) {
    throw new Error('Leverage must be a positive whole number up to 255.');
  }
  const data = Buffer.concat([header, ...legs, Buffer.from([isPrivate ? 1 : 0]),
    Buffer.from(multipliers.some(value => value > 1) ? multipliers : [])]);
  return new TransactionInstruction({programId, keys:[meta(owner, false, true), meta(vault, true, true), meta(CONFIG)], data});
}

// The caller signs with both the wallet and the new vault keypair.
export async function buildMainnetPoolCreation(connection, params) {
  const initialize = buildMainnetPoolInit(params);
  const space = 1024;
  const lamports = await connection.getMinimumBalanceForRentExemption(space, 'confirmed');
  return [
    SystemProgram.createAccount({
      fromPubkey: params.owner,
      newAccountPubkey: params.vault,
      programId: params.programId,
      space,
      lamports,
    }),
    initialize,
  ];
}

export function buildUsdcDeposit(params, amount) {
  const a = accounts(params);
  return [createAta(a, a.canonicalMint, a.owner), createAta(a, a.canonicalMint, a.authority), ember(a, 'deposit', amount), pool(a, 1, amount)];
}
export function buildUsdcWithdrawal(params, amount, {settled = false} = {}) {
  const a = accounts(params);
  return [createAta(a, a.canonicalMint, a.owner), createAta(a, USDC, a.owner), pool(a, settled ? 13 : 11, amount),
    createApproveInstruction(a.userToken, emberState, a.owner, amount), ember(a, 'withdraw', amount), createRevokeInstruction(a.userToken, a.owner)];
}

// This is a mainnet-only submission helper for a future mainnet UI. The
// caller must use the wallet's current connected account and show the amount.
export async function submitUsdcTransaction({connection, wallet, account, programId, vault, amount, action}) {
  if (!['deposit', 'refund', 'redeem'].includes(action)) throw new Error('Unknown pool action.');
  if (!account?.chains?.includes(SOLANA_MAINNET_CHAIN)) throw new Error('Connect a mainnet wallet account.');
  if (await connection.getGenesisHash() !== MAINNET_GENESIS) throw new Error('The configured RPC is not Solana mainnet.');
  const [config, program] = await Promise.all([connection.getAccountInfo(CONFIG), connection.getAccountInfo(programId)]);
  if (!config?.owner.equals(PHOENIX) || !program?.executable) throw new Error('Mainnet pool or Phoenix configuration is unavailable.');
  const owner = new PublicKey(account.address);
  const params = {programId, vault, owner, canonicalMint:CANONICAL};
  const instructions = action === 'deposit' ? buildUsdcDeposit(params, amount) : buildUsdcWithdrawal(params, amount, {settled:action === 'redeem'});
  const block = await connection.getLatestBlockhash('confirmed');
  const transaction = new Transaction({feePayer:owner, blockhash:block.blockhash, lastValidBlockHeight:block.lastValidBlockHeight}).add(...instructions);
  const input = {account, chain:SOLANA_MAINNET_CHAIN, transaction:transaction.serialize({requireAllSignatures:false})};
  let signature;
  if (account.features.includes(SolanaSignTransaction) && wallet.features[SolanaSignTransaction]) {
    const [{signedTransaction}] = await wallet.features[SolanaSignTransaction].signTransaction(input);
    signature = await connection.sendRawTransaction(signedTransaction);
  } else if (account.features.includes(SolanaSignAndSendTransaction) && wallet.features[SolanaSignAndSendTransaction]) {
    const [result] = await wallet.features[SolanaSignAndSendTransaction].signAndSendTransaction(input);
    signature = bs58.encode(result.signature);
  } else throw new Error('This wallet cannot sign Solana transactions.');
  const result = await connection.confirmTransaction({...block, signature}, 'confirmed');
  if (result.value.err) throw new Error(`Mainnet transaction failed: ${signature}`);
  return signature;
}
