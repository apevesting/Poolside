export function marketMaxLeverage(market, lots = 0) {
  const tiers = market?.leverageTiers ?? [];
  const index = tiers.findIndex(tier => lots <= tier.maxSizeBaseLots);
  if (index < 0) return 1;
  const tier = tiers[index];
  if (!Number.isFinite(tier.maxLeverage)) return 1;
  if (index === 0) return Math.max(1, Math.floor(tier.maxLeverage));
  const previous = tiers[index - 1];
  const progress = (lots - previous.maxSizeBaseLots) / (tier.maxSizeBaseLots - previous.maxSizeBaseLots);
  const limit = previous.maxLeverage + progress * (tier.maxLeverage - previous.maxLeverage);
  return Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1;
}

export function legLeverage(details, index) {
  const leverage = details.l?.[index];
  return Number.isInteger(leverage) && leverage >= 1 && leverage <= 255 ? leverage : 1;
}

export function paperReturn(pool, prices) {
  const {details, entry} = pool;
  const change = details.legs.reduce((sum, [, side], index) => {
    const allocation = details.w ? details.w[index] / 100 : 1 / details.legs.length;
    return sum + allocation * legLeverage(details, index) * side * (prices[index] / entry.values[index] - 1);
  }, 0);
  const equity = Math.max(0, 1 + (entry.checkpoint ?? 0));
  return Math.min(1, equity * Math.max(0, 1 + change) - 1);
}
