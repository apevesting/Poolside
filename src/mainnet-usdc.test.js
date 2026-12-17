import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair, SystemInstruction} from '@solana/web3.js';
import {buildMainnetPoolCreation, buildMainnetPoolInit, buildUsdcDeposit, buildUsdcWithdrawal, submitUsdcTransaction} from './mainnet-usdc.js';

const params = Object.fromEntries(['programId', 'vault', 'owner', 'canonicalMint'].map(key => [key, Keypair.generate().publicKey]));
test('deposit converts before funding in the same instruction sequence', () => {
  const ixs = buildUsdcDeposit(params, 123n);
  assert.equal(ixs.length, 4);
  assert.equal(ixs[2].programId.toBase58(), 'EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy');
  assert.equal(ixs[2].data.readBigUInt64LE(8), 123n);
  assert.equal(ixs[3].data[0], 1);
  assert.equal(ixs[3].data.readBigUInt64LE(1), 123n);
});
test('mainnet submission rejects a devnet RPC before requesting a signature', async () => {
  let signed = false;
  const connection = {getGenesisHash: async () => 'devnet'};
  const wallet = {features: {'solana:signTransaction': {signTransaction: () => { signed = true; }}}};
  const account = {address:params.owner.toBase58(), chains:['solana:mainnet'], features:['solana:signTransaction']};
  await assert.rejects(submitUsdcTransaction({connection, wallet, account, programId:params.programId, vault:params.vault, amount:1n, action:'deposit'}), /not Solana mainnet/);
  assert.equal(signed, false);
});
test('withdrawal transfers the exact payout before conversion and revokes approval', () => {
  for (const settled of [false, true]) {
    const ixs = buildUsdcWithdrawal(params, 123n, {settled});
    assert.equal(ixs[2].data[0], settled ? 13 : 11);
    assert.equal(ixs[2].data.readBigUInt64LE(1), 123n);
    assert.equal(ixs[4].data.readBigUInt64LE(9), 123n);
    assert.equal(ixs[5].data[0], 5); // SPL Token revoke
  }
  assert.throws(() => buildUsdcDeposit(params, 0n));
  assert.throws(() => buildUsdcWithdrawal(params, 1));
});


test('mainnet pool initialization appends leverage in market order', () => {
  const market = {
    orderbook: Keypair.generate().publicKey,
    spline: Keypair.generate().publicKey,
    maxLots: 100n,
    allocationBps: 5000,
  };
  const base = { ...params, markets: [market, {...market, orderbook: Keypair.generate().publicKey}] };
  const legacy = buildMainnetPoolInit(base);
  base.markets[1].leverage = 3;
  const leveraged = buildMainnetPoolInit(base);
  assert.deepEqual(leveraged.data.subarray(0, -2), legacy.data);
  assert.deepEqual([...leveraged.data.subarray(-2)], [1, 3]);
  base.markets[1].leverage = 0;
  assert.throws(() => buildMainnetPoolInit(base), /Leverage/);
});


test('pool creation allocates the vault before initializing it', async () => {
  const connection = {
    async getMinimumBalanceForRentExemption(space) {
      assert.equal(space, 1024);
      return 8_000_000;
    },
  };
  const [allocate, initialize] = await buildMainnetPoolCreation(connection, {
    ...params,
    markets: [{orderbook: Keypair.generate().publicKey, spline: Keypair.generate().publicKey,
      maxLots: 100n, allocationBps: 10_000}],
  });
  const account = SystemInstruction.decodeCreateAccount(allocate);
  assert.equal(account.space, 1024);
  assert.equal(account.lamports, 8_000_000);
  assert.ok(account.newAccountPubkey.equals(params.vault));
  assert.ok(account.programId.equals(params.programId));
  assert.ok(initialize.keys[1].pubkey.equals(account.newAccountPubkey));
  assert.equal(initialize.keys[1].isSigner, true);
});
