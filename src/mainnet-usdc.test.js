import {test} from 'node:test';
import assert from 'node:assert/strict';
import {Keypair} from '@solana/web3.js';
import {buildUsdcDeposit, buildUsdcWithdrawal} from './mainnet-usdc.js';

const params = Object.fromEntries(['programId', 'vault', 'owner', 'canonicalMint'].map(key => [key, Keypair.generate().publicKey]));
test('deposit converts before funding in the same instruction sequence', () => {
  const ixs = buildUsdcDeposit(params, 123n);
  assert.equal(ixs.length, 4);
  assert.equal(ixs[2].programId.toBase58(), 'EMBERpYNE6ehWmXymZZS2skiFmCa9V5dp14e1iduM5qy');
  assert.equal(ixs[2].data.readBigUInt64LE(8), 123n);
  assert.equal(ixs[3].data[0], 1);
  assert.equal(ixs[3].data.readBigUInt64LE(1), 123n);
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
