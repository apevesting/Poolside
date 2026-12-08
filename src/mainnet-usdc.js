// Transaction builders for the experimental mainnet vault. Amounts use token base units.
import {Buffer} from 'buffer';
import {PublicKey, SystemProgram, TransactionInstruction} from '@solana/web3.js';
import {TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createApproveInstruction, createRevokeInstruction} from '@solana/spl-token';

const PHOENIX = new PublicKey('EtrnLzgbS7nMMy5fbD42kXiUzGg8XQzJ972Xtk1cjWih');
const CONFIG = new PublicKey('2zskx2iyCvb6Stg7RBZkt1f6MrF4dpYtMG3yMvKwqtUZ');
const EMBER = new PublicKey('EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy');
const USDC = new PublicKey('EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v');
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
export function buildUsdcDeposit(params, amount) {
  const a = accounts(params);
  return [createAta(a, a.canonicalMint, a.owner), createAta(a, a.canonicalMint, a.authority), ember(a, 'deposit', amount), pool(a, 1, amount)];
}
export function buildUsdcWithdrawal(params, amount, {settled = false} = {}) {
  const a = accounts(params);
  return [createAta(a, a.canonicalMint, a.owner), createAta(a, USDC, a.owner), pool(a, settled ? 13 : 11, amount),
    createApproveInstruction(a.userToken, emberState, a.owner, amount), ember(a, 'withdraw', amount), createRevokeInstruction(a.userToken, a.owner)];
}
