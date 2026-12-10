import {test} from 'node:test';
import assert from 'node:assert/strict';
import {marketMaxLeverage, paperReturn} from './leverage.js';

test('Phoenix leverage limits fall as order size increases', () => {
  const market = {leverageTiers: [
    {maxLeverage: 10, maxSizeBaseLots: 100},
    {maxLeverage: 2, maxSizeBaseLots: 200},
  ]};
  assert.equal(marketMaxLeverage(market), 10);
  assert.equal(marketMaxLeverage(market, 100), 10);
  assert.equal(marketMaxLeverage(market, 150), 6);
  assert.equal(marketMaxLeverage(market, 200), 2);
  assert.equal(marketMaxLeverage(market, 201), 1);
  assert.equal(marketMaxLeverage(), 1);
});

test('paper returns apply leverage to longs and shorts, including after a rebalance', () => {
  const pool = {
    details: {legs: [['SOL', 1], ['BTC', -1]], w: [75, 25], l: [2, 4]},
    entry: {values: [100, 100], checkpoint: 0.25},
  };
  assert.equal(paperReturn(pool, [110, 90]), 0.5625);
  assert.equal(paperReturn(pool, [0, 200]), -1);
  assert.equal(paperReturn(pool, [200, 0]), 1);
  delete pool.details.l;
  assert.equal(paperReturn(pool, [110, 90]), 0.375);
});
