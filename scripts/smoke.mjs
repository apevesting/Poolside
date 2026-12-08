import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Connection, Keypair, SystemProgram, Transaction, TransactionInstruction, PublicKey, sendAndConfirmTransaction, LAMPORTS_PER_SOL } from '@solana/web3.js';

const rpc = new Connection(process.env.TEST_RPC || 'http://127.0.0.1:18899', 'confirmed');
const program = process.env.TEST_PROGRAM_ID ? new PublicKey(process.env.TEST_PROGRAM_ID) : Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync('program/target/deploy/perp_potluck-keypair.json')))).publicKey;
const manager = Keypair.generate();
const friend = Keypair.generate();
if (process.env.TEST_PAYER) {
  assert.equal(await rpc.getGenesisHash(), 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG', 'Funded smoke test requires devnet');
  const payer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(process.env.TEST_PAYER))));
  const funding = new Transaction();
  for (const wallet of [manager, friend]) funding.add(SystemProgram.transfer({
    fromPubkey: payer.publicKey, toPubkey: wallet.publicKey, lamports: LAMPORTS_PER_SOL / 50,
  }));
  await sendAndConfirmTransaction(rpc, funding, [payer]);
} else {
  for (const wallet of [manager, friend]) await rpc.confirmTransaction(await rpc.requestAirdrop(wallet.publicKey, LAMPORTS_PER_SOL));
}
const seed = Buffer.alloc(8, 9);
let [vault] = program.constructor.findProgramAddressSync([Buffer.from('vault'), manager.publicKey.toBuffer(), seed], program);
const settings = Buffer.alloc(10);
settings.writeUInt16LE(200, 8);
const settlement = Buffer.alloc(2);
settlement.writeInt16LE(1000);
const amount = value => { const data = Buffer.alloc(8); data.writeBigUInt64LE(BigInt(value)); return data; };
const payload = value => Buffer.from(JSON.stringify(value));
async function submit(signer, action, data, receiptOwner = signer.publicKey) {
  const keys = [
    {pubkey: signer.publicKey, isSigner: true, isWritable: true},
    {pubkey: vault, isSigner: false, isWritable: true},
    {pubkey: SystemProgram.programId, isSigner: false, isWritable: false},
  ];
  if ([1,2].includes(action)) {
    const [receipt] = program.constructor.findProgramAddressSync([Buffer.from('stake'), vault.toBuffer(), receiptOwner.toBuffer()], program);
    keys.push({pubkey:receipt,isSigner:false,isWritable:true});
  }
  const tx = new Transaction().add(new TransactionInstruction({programId:program,keys,data:Buffer.concat([Buffer.from([action]),data])}));
  return sendAndConfirmTransaction(rpc, tx, [signer]);
}
await submit(manager, 0, Buffer.concat([seed,Buffer.from([0]),settings,payload({name:'Test vault',strategy:'Pair trade',legs:[['SOL',1],['BTC',-1]]})]));
await submit(manager, 1, amount(3000));
await submit(friend, 1, amount(2000));
await assert.rejects(submit(manager, 2, amount(2000), friend.publicKey));
await assert.rejects(submit(manager, 6, Buffer.alloc(0)));
await assert.rejects(submit(friend, 2, amount(3000)));
await assert.rejects(submit(friend, 3, payload({values:[60,65000]})));
await submit(manager, 3, payload({values:[60,65000]}));
await assert.rejects(submit(friend, 2, amount(2000)));
const close = Buffer.concat([settlement, payload({values:[63,64000]})]);
await assert.rejects(submit(manager, 4, close));
await sendAndConfirmTransaction(rpc, new Transaction().add(SystemProgram.transfer({
  fromPubkey: manager.publicKey, toPubkey: vault, lamports: 500,
})), [manager]);
await submit(manager, 4, close);
await assert.rejects(submit(friend, 1, amount(100)));
await assert.rejects(submit(manager, 2, amount(0), friend.publicKey));
await assert.rejects(submit(manager, 6, Buffer.alloc(0)));
const before = await rpc.getBalance(vault);
await submit(friend, 2, amount(0));
assert.equal(before - await rpc.getBalance(vault), 2156);
await assert.rejects(submit(friend, 2, amount(0)));
await submit(manager, 2, amount(0));
const state = (await rpc.getAccountInfo(vault)).data;
assert.equal(state[32], 2);
const entryStart = 43 + state.readUInt16LE(41);
const entrySize = state.readUInt16LE(entryStart);
assert.deepEqual(JSON.parse(state.subarray(entryStart + 2, entryStart + 2 + entrySize)), {values:[60,65000]});
assert.equal(state.readBigUInt64LE(1120), 5000n);
assert.ok(state.readBigUInt64LE(1128) > 0n);
assert.equal(state.readBigUInt64LE(33), 0n);
console.log('Public test vault:', vault.toBase58());
console.log('Passed: create, pool, restrict withdrawals, restrict trading, open, close, and redeem funded profits after the withdrawal fee.');

settings.writeBigUInt64LE(600n);
const privateSeed = Buffer.alloc(8, 10);
[vault] = program.constructor.findProgramAddressSync([Buffer.from('vault'), manager.publicKey.toBuffer(), privateSeed], program);
await submit(manager, 0, Buffer.concat([privateSeed, Buffer.from([1]), settings, payload({name:'Private vault',legs:[['SOL',1]]})]));
const listed = await rpc.getProgramAccounts(program, {filters:[{dataSize:1136},{memcmp:{offset:900,bytes:'1'}}]});
assert.ok(listed.length >= 1);
assert.ok(!listed.some(account => account.pubkey.equals(vault)));
await assert.rejects(submit(friend, 1, amount(2000)));
await assert.rejects(submit(friend, 5, friend.publicKey.toBuffer()));
await submit(manager, 5, friend.publicKey.toBuffer());
await submit(friend, 1, amount(2000));
await submit(friend, 2, amount(2000));
console.log('Passed: public directory excludes private vaults, and private deposits require a manager invite.');

await submit(friend, 1, amount(2000));
const editBasket = (details, entry) => {
  const encoded = payload(details);
  const length = Buffer.alloc(2);
  length.writeUInt16LE(encoded.length);
  return Buffer.concat([length, encoded, entry ? payload(entry) : Buffer.alloc(0)]);
};
const fundingEdit = editBasket({name:'Private vault',legs:[['SOL',1]],w:[100]});
await assert.rejects(submit(friend, 7, fundingEdit));
await submit(manager, 7, fundingEdit);
await submit(manager, 3, payload({values:[60]}));
const rebalance = editBasket({name:'Private vault',legs:[['SOL',-1]],w:[100]}, {values:[63],checkpoint:0.05,exits:[63]});
await assert.rejects(submit(friend, 7, rebalance));
await submit(manager, 7, rebalance);
const rebalanced = (await rpc.getAccountInfo(vault)).data;
const start = 43 + rebalanced.readUInt16LE(41);
assert.deepEqual(JSON.parse(rebalanced.subarray(43,start)).legs, [['SOL',-1]]);
assert.deepEqual(JSON.parse(rebalanced.subarray(start+2,start+2+rebalanced.readUInt16LE(start))), {values:[63],checkpoint:0.05,exits:[63]});
console.log('Passed: manager-only basket edits and live rebalance checkpoint.');

await submit(manager, 4, Buffer.concat([Buffer.alloc(2), payload({values:[60]})]));
await assert.rejects(submit(manager, 7, fundingEdit));
await submit(friend, 2, amount(0));
console.log('Passed: immediate withdrawal on a vault created with legacy cooldown bytes.');
