import { getWallets } from '@wallet-standard/app';
import { SOLANA_DEVNET_CHAIN } from '@solana/wallet-standard-chains';
import { SolanaSignTransaction, SolanaSignAndSendTransaction } from '@solana/wallet-standard-features';
import bs58 from 'bs58';
import { Connection, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { Buffer } from 'buffer';
import { createPoolChart } from './pool-chart.js';
import {legLeverage, marketMaxLeverage, paperReturn} from './leverage.js';
import './style.css';
globalThis.Buffer ??= Buffer;

const api = 'https://perp-api.phoenix.trade';
const rpc = new Connection(import.meta.env.VITE_SOLANA_RPC || 'https://api.devnet.solana.com', 'confirmed');
const program = import.meta.env.VITE_VAULT_PROGRAM_ID ? new PublicKey(import.meta.env.VITE_VAULT_PROGRAM_ID) : null;
const wallets = getWallets();
const devnetGenesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
let activeWallet, activeAccount, stopWalletEvents;
const featured = ['SOL', 'BTC', 'ETH'];
const practicePool = '5s2tQY9yPNPuYd9KcRdKp3tt1nQ7CGRsWaHcr7buhUep';
const featuredPool = '78s1nngHRcc3H6zZ2mQeTRZtnYdNs2xNqJ5WUfpquibv';
const previewEntries = new Map();
let featuredPerformance;
const listedPerformance = new Map();
const archivedDemoPools = new Set([
  '6mAnALtKeAnArAkd6b7kfYVifXL6kvNXWQL8obpFXk3G',
  '7UV1thvQMKxTpvMRTowC3MeTQDPzLaoffchurGf3PeUy',
  'JCSUaqZNRx5Wvy1XBuxFCL3vv2mtMdjWv1E5WwjuHZYE',
]);
const basket = new Map();
const weights = new Map();
const marketColors = ['#439276', '#e4bf54', '#77a7a4', '#d98b72', '#8c9f68', '#b69bce', '#d5a75f', '#7e9cb5'];
const leverageByMarket = new Map();
let editingPool = null;
let createStep = 0;
const markets = new Map();
const prices = new Map();
let updatePoolChart;
const books = new Map();
const subscribedBooks = new Set();
const vaultSize = 1136;
let marketSocket;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const format = value => Number(value).toLocaleString('en-US', { maximumFractionDigits: 6 });
const usd = value => '$' + Number(value).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: Math.abs(value) < 1 ? 8 : 2});
const explorer = key => 'https://explorer.solana.com/' + key + '?cluster=devnet';
let user, selected, vault, deposit = 0n, busy = false;
let lastSignature = '';
const $ = id => document.getElementById(id);

$('app').innerHTML = `
<div class="network-banner"><strong>DEVNET DEMO</strong><span>Uses Devnet SOL and simulated trades. No real funds are traded.</span></div>
<header><a class="brand" href="./"><img src="/poolside.svg" alt="" width="28" height="28">Poolside</a><nav><a class="faucet" href="https://faucet.solana.com/" target="_blank" rel="noopener noreferrer">Devnet SOL faucet ↗</a><button data-slot="button" id="open-guide" type="button" data-variant="outline">How it works</button><button data-slot="button" id="connect">Connect wallet</button></nav></header>
<main>
<section class="hero"><div><h1>Pool your funds. Pick your side.</h1><p class="intro">Poolside lets friends pool funds and trade a shared portfolio of long and short positions on Solana.</p><a class="cta" data-slot="button" href="#vaults">Explore pools</a></div>
<aside class="board" data-slot="card"><div class="board-title"><span>Phoenix markets</span><small id="feed">Connecting</small></div><div id="quotes"></div></aside></section>
<section id="vaults">
<div class="directory"><div><h2>Pools</h2><p>Browse public pools, see what they’re trading, and join while deposits are open.</p></div><button data-slot="button" id="open-create" type="button">Create pool</button></div>
<div id="featured-pool"></div><div class="pool-filters"><label>Search pools<input data-slot="input" id="pool-search" type="search" placeholder="e.g. Weekend Trades or SOL"></label><label>Status<select data-slot="select" id="pool-filter"><option value="all">All statuses</option><option value="funding">Accepting deposits</option><option value="trading">Trading</option><option value="settled">Settled</option></select></label><button data-slot="button" id="reload-directory" type="button">Refresh</button></div>
<div id="directory" aria-live="polite"></div><p id="pool-filter-empty" hidden>No pools match these filters.</p>
<p id="status" role="status"></p><div id="receipt"></div></section></main>
<dialog data-slot="dialog" id="create-dialog" class="pool-dialog" aria-labelledby="create-title">
<header><h2 id="create-title">Create a pool</h2><form method="dialog"><button data-slot="button" aria-label="Close create pool">×</button></form></header>
<form id="create" novalidate>
<ol class="create-progress" aria-label="Form progress"><li>Details</li><li>Markets</li><li>Allocation</li></ol>
<div id="create-body">
<section data-create-step>
<label>Pool name<input data-slot="input" name="name" maxlength="32" placeholder="e.g. Weekend Trades" required></label>
<div class="create-settings"><label>Visibility<select data-slot="select" name="visibility"><option value="0">Public</option><option value="1">Private · invited wallets only</option></select></label>
<label>Withdrawal fee (%)<input data-slot="input" name="fee" type="number" min="0" max="10" step="0.01" value="0" placeholder="0.00" required></label></div>
</section>
<section data-create-step hidden>
<label>Search Phoenix markets<input data-slot="input" id="market-search" type="search" placeholder="e.g. SOL, Bitcoin, or equities" autocomplete="off"></label>
<div id="market-results"></div><ul id="picked-markets" aria-label="Selected markets"></ul>
</section>
<section data-create-step hidden aria-label="Basket allocation" tabindex="-1">
<div id="allocation-editor"></div><label class="preview-balance">Example pool size (Devnet SOL)<input data-slot="input" id="preview-size" type="number" min="0" step="any" value="10" placeholder="e.g. 10"></label><ul id="basket-list"></ul><p id="rebalance-note" hidden>Saving locks new entry prices. Gains and losses carry forward.</p>
</section>
</div>
<p id="create-status" role="status"></p><div class="dialog-receipt" id="create-receipt"></div>
<div class="create-actions"><button data-slot="button" id="create-back" data-variant="outline" type="button" hidden>Back</button><button data-slot="button" id="create-next" type="submit">Continue</button></div>
</form>
</dialog>
<dialog data-slot="dialog" id="details-dialog" class="pool-dialog" aria-labelledby="vault-name"><header><div class="pool-header-title"><strong>Pool details</strong><button data-slot="button" id="share" type="button" class="pool-icon-button" aria-label="Copy invite link" title="Copy invite link"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.1.5l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.1-.5l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7"/></svg></button><button data-slot="button" id="refresh" type="button" class="pool-icon-button" aria-label="Refresh pool" title="Refresh pool"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5"/><path d="M4 17v-5h5"/><path d="M5.6 9a7 7 0 0 1 11.6-2.3L20 12M4 12l2.8 5.3A7 7 0 0 0 18.4 15"/></svg></button></div><div class="pool-header-actions"><a id="address" target="_blank" rel="noopener noreferrer" aria-label="View pool account on Solana Explorer (opens in a new tab)">View transaction ↗</a><form method="dialog"><button data-slot="button" aria-label="Close pool details">×</button></form></div></header><div id="vault"></div><p id="details-status" role="status"></p><div class="dialog-receipt" id="details-receipt"></div></dialog>
<dialog data-slot="dialog" id="guide-dialog" class="pool-dialog" aria-labelledby="guide-title"><header><h2 id="guide-title">How Poolside works</h2><form method="dialog"><button data-slot="button" aria-label="Close guide">×</button></form></header><div class="pool-guide">
<p>Poolside uses Devnet SOL and simulates trades with live Phoenix prices. On Solana mainnet, pools will use USDC, and creators will manage them the same way.</p>
<ol>
<li><strong>Join a pool.</strong> Connect a devnet wallet, choose a pool accepting deposits, and deposit Devnet SOL.</li>
<li><strong>Follow the basket.</strong> Check the market charts and paper return in pool details. While deposits are open, the return is a preview.</li>
<li><strong>Withdraw.</strong> You can take back your deposit while the pool is funding. Once trading starts, wait for the manager to settle, then claim your share.</li>
</ol>
<p><strong>Managing a pool?</strong> Choose long or short markets, set allocations totaling 100%, and share the pool link. To make changes, connect the creator wallet and select <strong>Edit basket</strong>. Starting paper trading locks entry prices and closes deposits.</p>
<p><strong>Your deposit is yours to withdraw.</strong> Only your wallet can withdraw your share. The manager can settle the pool, and basket gains or losses affect what you receive.</p>
<button data-slot="button" id="open-practice-pool" type="button">Open Deposit Here</button>
</div></dialog>
<dialog data-slot="dialog" id="wallet-dialog" aria-labelledby="wallet-title"><h2 id="wallet-title">Connect a devnet wallet</h2><div id="wallet-options"></div><form method="dialog"><button data-slot="button">Cancel</button></form></dialog><footer><strong class="brand"><img src="/poolside.svg" alt="" width="28" height="28">Poolside</strong><span>Devnet SOL deposits. Paper trades at Phoenix prices.</span><a class="social-link" href="https://x.com/PoolsidePerps" target="_blank" rel="noopener noreferrer">Poolside on X ↗</a></footer>`;

function fresh(symbol) {
  const quote = prices.get(symbol);
  return quote && Date.now() - quote.time < 30000 ? quote : null;
}
function executionQuote(symbol, side) {
  const book = books.get(symbol);
  if (!book || Date.now() - book.time >= 30000) return null;
  const value = side === 1 ? book.ask : book.bid;
  return Number.isFinite(value) && value > 0 ? value : null;
}
function syncBooks() {
  if (marketSocket?.readyState !== WebSocket.OPEN) return;
  const wanted = new Set([...basket.keys(), ...(vault?.details.legs.map(([symbol]) => symbol) ?? []), ...(featuredPerformance?.details.legs.map(([symbol]) => symbol) ?? [])]);
  for (const {pool} of listedPerformance.values()) {
    if (!pool.open) continue;
    for (const [symbol] of pool.details.legs) {
      if (wanted.size < 24) wanted.add(symbol);
    }
  }
  const send = (type, coin) => marketSocket.send(JSON.stringify({type, subscription:{channel:'l2Book',coin}}));
  for (const symbol of subscribedBooks) {
    if (wanted.has(symbol)) continue;
    send('unsubscribe', symbol);
    subscribedBooks.delete(symbol);
    books.delete(symbol);
  }
  for (const symbol of wanted) {
    if (subscribedBooks.has(symbol)) continue;
    send('subscribe', symbol);
    subscribedBooks.add(symbol);
  }
}
function updateEntryEstimates() {
  for (const quote of document.querySelectorAll('[data-quote]')) {
    const side = basket.get(quote.dataset.quote);
    const price = executionQuote(quote.dataset.quote, side);
    const label = side === 1 ? 'Ask' : 'Bid';
    quote.textContent = price ? label + ' · Est. entry ' + usd(price) : label + ' unavailable';
  }
}
function updateMarkets() {
  $('quotes').replaceChildren(...featured.map(symbol => {
    const row = document.createElement('div');
    row.className = 'quote';
    const price = fresh(symbol);
    row.textContent = symbol + ' / USD';
    const value = document.createElement('strong');
    value.textContent = price ? usd(price.value) : '—';
    row.append(value);
    return row;
  }));
  const live = featured.map(fresh).filter(Boolean);
  $('feed').textContent = live.some(q => q.source === 'mid') ? '● Live mids' : live.length ? 'REST marks' : 'Waiting for prices';
  updatePnl();
  if ($('details-dialog').open) updatePoolChart?.();
  updateEntryEstimates();
}
function record(symbol, value, source, slot) {
  if (!Number.isFinite(value) || value <= 0) return;
  const current = fresh(symbol);
  if (source === 'mark' && current?.source === 'mid' || current && slot < current.slot) return;
  prices.set(symbol, {value, source, slot, time: Date.now()});
}
async function rest() {
  const symbols = new Set([...featured, ...basket.keys(), ...(vault?.details.legs.map(([symbol]) => symbol) ?? []), ...(featuredPerformance?.details.legs.map(([symbol]) => symbol) ?? [])]);
  for (const {pool} of listedPerformance.values()) {
    if (pool.open || pool.settled) continue;
    for (const [symbol] of pool.details.legs) if (symbols.size < 16) symbols.add(symbol);
  }
  await Promise.allSettled([...symbols].filter(symbol => fresh(symbol)?.source !== 'mid').map(async symbol => {
    const response = await fetch(api + '/v1/market/' + symbol + '/mark-price', {signal: AbortSignal.timeout(8000)});
    if (!response.ok) return;
    const data = await response.json();
    record(symbol, data.markPrice?.price, 'mark', data.slot);
  }));
  updateMarkets();
}
function stream() {
  const socket = new WebSocket('wss://perp-api.phoenix.trade/v1/ws');
  marketSocket = socket;
  socket.onopen = () => {
    socket.send(JSON.stringify({type:'subscribe',subscription:{channel:'allMids'}}));
    syncBooks();
  };
  socket.onmessage = event => {
    try {
      const data = JSON.parse(event.data);
      if (data.channel === 'l2Book' && subscribedBooks.has(data.coin)) {
        const snapshotTime = Number(data.timestamp) * 1000;
        if (!Number.isFinite(snapshotTime) || data.slot < books.get(data.coin)?.slot) return;
        books.set(data.coin, {bid:data.bids?.[0]?.[0],ask:data.asks?.[0]?.[0],slot:data.slot,time:Math.min(Date.now(), snapshotTime)});
        updateEntryEstimates();
        updatePnl();
        return;
      }
      if (data.channel !== 'allMids') return;
      for (const [symbol, value] of Object.entries(data.mids)) record(symbol, value, 'mid', data.slot);
      updateMarkets();
    } catch { /* Ignore malformed market updates. */ }
  };
  socket.onerror = () => socket.close();
  socket.onclose = () => {
    subscribedBooks.clear();
    books.clear();
    updateMarkets();
    setTimeout(stream, 3000);
  };
}

function status(message) {
  $('status').textContent = message;
  $('create-status').textContent = message;
  $('details-status').textContent = message;
}
async function run(task) {
  if (busy) return;
  busy = true;
  try { await task(); } catch (error) { status(error.message || String(error)); }
  finally { busy = false; }
}
function requireProgram() {
  if (!program) throw new Error('Set VITE_VAULT_PROGRAM_ID to the deployed devnet program ID.');
}
function chooseWallet() {
  const dialog = $('wallet-dialog');
  const options = $('wallet-options');
  return new Promise((resolve, reject) => {
    let choice;
    const render = () => {
      const compatible = wallets.get().filter(wallet =>
        wallet.chains.includes(SOLANA_DEVNET_CHAIN) && wallet.features['standard:connect']
        && (wallet.features[SolanaSignTransaction] || wallet.features[SolanaSignAndSendTransaction]));
      options.replaceChildren();
      if (!compatible.length) options.textContent = 'Install or unlock a Solana Wallet Standard wallet that supports devnet.';
      for (const wallet of compatible) {
        const button = document.createElement('button');
        button.dataset.slot = 'button';
        button.type = 'button';
        button.textContent = wallet.name;
        button.onclick = () => { choice = wallet; dialog.close(); };
        options.append(button);
      }
    };
    const unregister = wallets.on('unregister', render);
    const register = wallets.on('register', render);
    dialog.addEventListener('close', () => {
      unregister();
      register();
      if (choice) resolve(choice);
      else reject(new Error('Wallet selection cancelled.'));
    }, {once:true});
    render();
    dialog.showModal();
  });
}
function supportsDevnet(account) {
  return account.chains.includes(SOLANA_DEVNET_CHAIN)
    && (account.features.includes(SolanaSignTransaction) || account.features.includes(SolanaSignAndSendTransaction));
}
function clearWallet() {
  stopWalletEvents?.();
  stopWalletEvents = undefined;
  activeWallet = activeAccount = user = undefined;
  $('connect').textContent = 'Connect wallet';
  if (vault) {
    vault.invited = false;
    deposit = 0n;
    renderVault();
  }
}
async function connect() {
  const wallet = await chooseWallet();
  const {accounts} = await wallet.features['standard:connect'].connect();
  const account = accounts.find(supportsDevnet);
  if (!account) throw new Error('This wallet did not provide a devnet account. Enable devnet and reconnect.');
  clearWallet();
  activeWallet = wallet;
  activeAccount = account;
  user = new PublicKey(account.address);
  stopWalletEvents = wallet.features['standard:events']?.on('change', ({accounts: next}) => {
    if (next && !next.some(candidate => candidate.address === account.address && supportsDevnet(candidate))) {
      clearWallet();
      status('Wallet account changed. Reconnect to continue.');
    }
  });
  $('connect').textContent = wallet.name + ' · ' + account.address.slice(0, 4) + '…' + account.address.slice(-4);
  if (selected) await refresh();
}
function addressForStake(address) {
  return PublicKey.findProgramAddressSync([Buffer.from('stake'), address.toBuffer(), user.toBuffer()], program)[0];
}
async function transact(address, action, payload, stake = false, transfer = null) {
  requireProgram();
  if (!user) await connect();
  const keys = [
    {pubkey:user,isSigner:true,isWritable:true},
    {pubkey:address,isSigner:false,isWritable:true},
    {pubkey:SystemProgram.programId,isSigner:false,isWritable:false},
  ];
  if (stake) keys.push({pubkey:addressForStake(address),isSigner:false,isWritable:true});
  const wallet = activeWallet;
  const account = activeAccount;
  if (await rpc.getGenesisHash() !== devnetGenesis) throw new Error('The configured RPC is not Solana devnet.');
  const block = await rpc.getLatestBlockhash();
  const tx = new Transaction({feePayer:user, blockhash:block.blockhash, lastValidBlockHeight:block.lastValidBlockHeight});
  tx.add(transfer ?? new TransactionInstruction({programId:program,keys,data:Buffer.concat([Buffer.from([action]),Buffer.from(payload)])}));
  status('Approve the devnet transaction in your wallet.');
  if (!account || account !== activeAccount) throw new Error('Wallet changed. Reconnect and try again.');
  const input = {account, chain: SOLANA_DEVNET_CHAIN, transaction: tx.serialize({requireAllSignatures:false})};
  let signature;
  if (account.features.includes(SolanaSignTransaction) && wallet.features[SolanaSignTransaction]) {
    const [{signedTransaction}] = await wallet.features[SolanaSignTransaction].signTransaction(input);
    signature = await rpc.sendRawTransaction(signedTransaction);
  } else {
    const [result] = await wallet.features[SolanaSignAndSendTransaction].signAndSendTransaction(input);
    signature = bs58.encode(result.signature);
  }
  lastSignature = signature;
  showReceipt();
  status('Waiting for devnet confirmation…');
  const confirmation = await rpc.confirmTransaction({...block,signature}, 'confirmed');
  if (confirmation.value.err) throw new Error('Devnet rejected the transaction. See the receipt for details.');
  status('Confirmed on Solana devnet.');
}
function showReceipt() {
  const link = document.createElement('a');
  link.href = explorer('tx/' + lastSignature);
  link.target = '_blank';
  link.rel = 'noopener';
  link.textContent = 'View transaction on Solana Explorer ↗';
  $('receipt').replaceChildren(link);
  $('create-receipt').replaceChildren(link.cloneNode(true));
  $('details-receipt').replaceChildren(link.cloneNode(true));
}
function readJson(data) { return JSON.parse(decoder.decode(data)); }
async function refresh() {
  requireProgram();
  const account = await rpc.getAccountInfo(selected);
  if (!account?.owner.equals(program) || account.data.length !== vaultSize) throw new Error('No Poolside vault at that devnet address.');
  const data = account.data;
  const start = 43 + data.readUInt16LE(41);
  const length = data.readUInt16LE(start);
  vault = {
    manager: new PublicKey(data.subarray(0,32)),
    open: data[32] === 1,
    settled: data[32] === 2,
    fee: data.readUInt16LE(1108),
    performance: data.readInt16LE(1118),
    initialTotal: data.readBigUInt64LE(1120),
    openedAt: Number(data.readBigUInt64LE(1128)) * 1000,
    reserve: Math.max(0, account.lamports - await rpc.getMinimumBalanceForRentExemption(vaultSize) - Number(data.readBigUInt64LE(33))),
    private: data[900] === 1,
    invited: user && Array.from({length: 6}, (_, index) => data.subarray(901+32*index,933+32*index)).some(member => member.equals(user.toBuffer())),
    total: data.readBigUInt64LE(33),
    details: readJson(data.subarray(43,start)),
    exitSpace: 898 - start - length,
    entry: length ? readJson(data.subarray(start+2,start+2+length)) : null,
    exit: length && data[32] === 2 ? readJson(data.subarray(start+2+length,900).filter(byte => byte !== 0)) : null,
  };
  deposit = 0n;
  if (user) {
    const receipt = await rpc.getAccountInfo(addressForStake(selected));
    if (receipt?.owner.equals(program) && receipt.data.length === 8) deposit = receipt.data.readBigUInt64LE();
  }
  renderVault();
  syncBooks();
  void rest();
}
async function load(address) {
  const previous = selected;
  selected = new PublicKey(address);
  try { await refresh(); } catch (error) { selected = previous; throw error; }
  const url = new URL(location.href);
  url.searchParams.set('vault', selected.toBase58());
  history.replaceState(null, '', url);
  if (!$('details-dialog').open) $('details-dialog').showModal();
  updatePoolChart?.();
}
function allocation(details, index) {
  return details.w ? details.w[index] / 100 : 1 / details.legs.length;
}
function validatePaperLeverage(details, total, checkpoint = 0) {
  details.legs.forEach(([symbol], index) => {
    const leverage = legLeverage(details, index);
    if (leverage === 1) return;
    const market = markets.get(symbol);
    const solPrice = fresh('SOL')?.value;
    const markPrice = fresh(symbol)?.value;
    if (!market || !solPrice || !markPrice) {
      throw new Error('Wait for Phoenix market limits and prices before opening leveraged positions.');
    }
    const equity = Number(total) / 1e9 * Math.max(0, 1 + checkpoint);
    const exposure = equity * allocation(details, index) * leverage;
    const lots = Math.floor(exposure * solPrice / markPrice * 10 ** market.baseLotsDecimals);
    if (leverage > marketMaxLeverage(market, lots)) {
      throw new Error(`${symbol} cannot open at ${leverage}x for this pool size. Lower its leverage or allocation.`);
    }
  });
}
function equalWeights() {
  weights.clear();
  if (!basket.size) return;
  const base = Math.floor(100 / basket.size);
  [...basket.keys()].forEach((symbol, index) => weights.set(symbol, base + (index < 100 % basket.size ? 1 : 0)));
}

function renderPerformance(target, pool, address, contribution = 0n) {
  if (!target || !pool) return;
  const preview = !pool.open && !pool.settled;
  let returns = pool.performance / 10000;
  let label = 'paper return at settlement';
  if (!pool.settled) {
    const current = pool.details.legs.map(([symbol, side]) => preview ? fresh(symbol)?.value : executionQuote(symbol, -side));
    if (!current.every(value => Number.isFinite(value) && value > 0)) {
      target.textContent = 'Waiting for Phoenix quotes';
      target.removeAttribute('data-return');
      return;
    }
    if (preview) {
      const fingerprint = JSON.stringify([address, pool.details.legs, pool.details.w, pool.details.l]);
      if (!previewEntries.has(fingerprint)) previewEntries.set(fingerprint, current);
      const hasCreationPrices = pool.details.preview?.length === current.length && pool.details.preview.every(value => Number.isFinite(value) && value > 0);
      const values = hasCreationPrices ? pool.details.preview : previewEntries.get(fingerprint);
      returns = paperReturn({...pool, entry:{values}}, current);
      label = hasCreationPrices ? 'paper preview since basket setup' : 'paper preview since first quote this session';
    } else {
      if (!pool.entry?.values) {
        target.textContent = 'Entry prices unavailable';
        return;
      }
      returns = paperReturn(pool, current);
      label = 'live paper return since entry';
    }
  }
  const percent = (returns >= 0 ? '+' : '') + (returns * 100).toFixed(2) + '%';
  target.replaceChildren();
  const value = document.createElement('strong');
  value.textContent = percent;
  target.append(value, ' ' + label);
  target.dataset.return = returns < 0 ? 'loss' : returns > 0 ? 'gain' : 'flat';
  if (pool.open && contribution > 0n) {
    target.append(' · Your paper gain/loss: ' + format(Number(contribution) / 1e9 * returns) + ' Devnet SOL');
  }
}
function updatePnl() {
  renderPerformance($('pnl'), vault, selected?.toBase58(), deposit);
  renderPerformance($('featured-performance'), featuredPerformance, featuredPool);
  for (const [address, {target, pool}] of listedPerformance) renderPerformance(target, pool, address);
}
function poolStage(open, settled) {
  if (settled) return {label:'Settled', kind:'settled'};
  return open ? {label:'Trading', kind:'trading'} : {label:'Accepting deposits', kind:'funding'};
}
function renderWhatIf(details) {
  const market = $('scenario-market');
  const move = $('scenario-move');
  for (const [symbol] of details.legs) market.add(new Option(symbol));
  function update() {
    const index = market.selectedIndex;
    const [, side] = details.legs[index];
    const change = Number(move.value);
    const impact = change * side * allocation(details, index) * legLeverage(details, index);
    const signed = value => (value > 0 ? '+' : '') + format(value === 0 ? 0 : value) + '%';
    $('scenario-move-value').textContent = signed(change);
    $('scenario-impact').textContent = signed(impact);
    move.setAttribute('aria-valuetext', signed(change));
  }
  market.onchange = move.oninput = update;
  update();
}

function chartEvents(pool) {
  if (!pool.entry) return [];
  const rebalance = pool.entry.checkpoint !== undefined;
  const events = [
    {label:rebalance ? 'Rebalance' : 'Entry', time:rebalance ? pool.entry.t * 1000 : pool.openedAt, values:pool.entry.values},
    {label:'Exit', time:pool.exit?.t * 1000, values:pool.exit?.values},
  ];
  return events.flatMap(event => pool.details.legs.map(([symbol], index) => ({
    label:event.label, time:event.time, symbol, price:event.values?.[index], color:marketColors[index % marketColors.length],
  }))).filter(event => Number.isFinite(event.time) && event.time > 0 && Number.isFinite(event.price));
}

// Keep existing rounds and the same payload limits when there's no room for an event timestamp.
function encodeTradeEvent(event, maxBytes) {
  const timed = Buffer.from(JSON.stringify({...event, t:Math.floor(Date.now() / 1000)}));
  return timed.length <= maxBytes ? timed : Buffer.from(JSON.stringify(event));
}

function renderVault() {
  const target = $('vault');
  const owner = user?.equals(vault.manager);
  const redeemable = vault.settled && deposit > 0n;
  const stage = poolStage(vault.open, vault.settled);
  const funding = !vault.open && !vault.settled;
  const canDeposit = funding && (!vault.private || owner || vault.invited);
  const canWithdraw = funding && deposit > 0n;
  const canFundReserve = owner && !vault.settled;
  const depositStatus = vault.settled
    ? 'This round is complete. Deposits are closed.'
    : vault.open
      ? 'Deposits are paused while the basket is trading.'
      : !canDeposit ? 'This pool accepts deposits from invited wallets.' : '';
  const phase = vault.settled ? 3 : vault.open ? 1 : 0;
  const timeline = ['Deposits', 'Trading', 'Settled', 'Withdrawals'].map((label, i) =>
    `<li ${i === phase ? 'aria-current="step"' : ''} class="${i < phase ? 'complete' : ''}">${label}</li>`).join('');
  const gross = deposit * BigInt(10000 + vault.performance) / 10000n;
  const payout = gross - gross * BigInt(vault.fee) / 10000n;
  target.innerHTML = `<div class="pool-detail-heading"><div><small>${vault.private ? 'Private pool' : 'Public pool'}</small><h2 id="vault-name"></h2></div><div class="pool-head-metrics"><span data-slot="badge" class="pool-stage ${stage.kind}">${stage.label}</span><p id="pnl" class="pool-performance pool-head-return"></p></div></div>
  <ol class="round-timeline" aria-label="Round progress">${timeline}</ol>
  <section class="pool-overview" aria-label="Pool allocation and deposits"><div id="vault-legs"></div><div class="pool-balances"><div><small>Pooled · Devnet SOL</small><strong id="vault-total"></strong></div><div><small>Your deposit · Devnet SOL</small><strong id="vault-share"></strong></div></div></section>
  ${depositStatus ? `<p class="pool-notice">${depositStatus}</p>` : ''}<p id="terms"></p>
  ${vault.entry ? '<div class="pool-positions"><h3>Paper positions</h3><p id="initial-balance"></p><ul id="entry-log"></ul></div>' : ''}
  ${canDeposit || canWithdraw || canFundReserve ? `<form id="fund"><label>Amount in Devnet SOL<input data-slot="input" name="amount" type="number" placeholder="e.g. 0.5" min="0.000000001" step="0.000000001" required></label><div class="actions">${canDeposit ? '<button data-slot="button" value="1">Deposit</button>' : ''}${canWithdraw ? '<button data-slot="button" value="2">Withdraw</button>' : ''}${canFundReserve ? '<button data-slot="button" value="7">Fund payouts</button>' : ''}</div></form>` : ''}
  ${vault.private && user?.equals(vault.manager) ? '<form id="invite-wallet"><label>Invite a wallet<input data-slot="input" name="wallet" placeholder="Solana wallet address" required></label><button data-slot="button">Allow wallet</button></form>' : ''}
  <details class="pool-scenario"><summary>What if a market moves?</summary>
  <div class="scenario-controls"><label>Market<select data-slot="select" id="scenario-market"></select></label><label>Price move <output id="scenario-move-value">0%</output><input data-slot="input" id="scenario-move" type="range" min="-25" max="25" step="0.5" value="0"></label></div>
  <p class="scenario-result">Estimated basket impact <output id="scenario-impact" aria-live="polite"></output></p><p class="scenario-note">Assumes other prices stay flat. Before fees, funding, and liquidation.</p></details>
  <section id="pool-chart" class="pool-chart"></section>
  ${owner && !vault.settled ? `<section class="manager-panel"><h3>Manage pool</h3><p>${vault.open ? 'Edit the basket to rebalance, or settle to let depositors withdraw.' : 'Keep accepting deposits or start paper trading. Starting closes deposits.'}</p><div class="actions"><button data-slot="button" id="edit-basket" data-variant="outline">Edit basket</button><button data-slot="button" id="position" ${funding && vault.total === 0n ? 'disabled' : ''}>${vault.open ? 'Settle pool' : 'Start paper trading'}</button></div></section>` : ''}
  ${redeemable ? '<button data-slot="button" id="redeem">Withdraw settlement</button><p id="payout"></p>' : ''}
  ${owner && vault.total === 0n && vault.reserve > 0 ? '<button data-slot="button" id="sweep">Withdraw reserve and fees</button>' : ''}`;
  $('terms').textContent = (vault.fee / 100) + '% withdrawal fee'
    + (vault.settled ? ' · Withdrawals available' : ' · ' + format(vault.reserve / 1e9) + ' Devnet SOL payout reserve');
  if ($('redeem')) {
    $('payout').textContent = 'Your payout: ' + format(Number(payout) / 1e9) + ' Devnet SOL after fees';
    $('redeem').onclick = () => run(async () => {
      await transact(selected, 2, Buffer.alloc(8), true);
      await refresh();
    });
  }
  if ($('sweep')) $('sweep').onclick = () => run(async () => {
    await transact(selected, 6, new Uint8Array());
    await refresh();
  });
  $('vault-name').textContent = vault.details.name;
  if (vault.details.legs.length) renderWhatIf(vault.details);
  else target.querySelector('.pool-scenario').hidden = true;
  updatePoolChart = createPoolChart($('pool-chart'), {
    api, usd, address:selected.toBase58(), symbols:vault.details.legs.map(([symbol]) => symbol),
    events:chartEvents(vault),
    quote: symbol => $('details-dialog').open ? fresh(symbol) : null,
  });
  if ($('edit-basket')) $('edit-basket').onclick = () => {
    editingPool = selected.toBase58();
    basket.clear();
    leverageByMarket.clear();
    vault.details.legs.forEach(([symbol, side], index) => {
      basket.set(symbol, side);
      leverageByMarket.set(symbol, legLeverage(vault.details, index));
    });
    equalWeights();
    if (vault.details.w) vault.details.legs.forEach(([symbol], index) => weights.set(symbol, vault.details.w[index]));
    const form = $('create');
    form.elements.name.value = vault.details.name;
    openCreateForm();
  };
  if (vault.entry) {
    $('initial-balance').textContent = 'Opened with ' + format(Number(vault.initialTotal) / 1e9) + ' Devnet SOL on ' + new Date(vault.openedAt).toLocaleString();
    $('entry-log').replaceChildren(...vault.details.legs.map(([symbol, side], index) => {
      const row = document.createElement('li');
      const allocated = Number(vault.initialTotal) / 1e9 * Math.max(0, 1 + (vault.entry.checkpoint ?? 0)) * allocation(vault.details, index);
      const exit = vault.exit ? ' → ' + usd(vault.exit.values[index]) : '';
      row.textContent = (side === 1 ? 'Long ' : 'Short ') + symbol + ' · ' + usd(vault.entry.values[index]) + exit + ' · ' + format(allocated * legLeverage(vault.details, index)) + ' Devnet SOL exposure';
      return row;
    }));
  }
  if ($('invite-wallet')) $('invite-wallet').onsubmit = event => {
    event.preventDefault();
    const address = new FormData(event.currentTarget).get('wallet').trim();
    run(async () => {
      await transact(selected, 5, new PublicKey(address).toBuffer());
      await refresh();
    });
  };
  $('vault-legs').replaceChildren(allocationChart(vault.details));
  $('vault-total').textContent = format(Number(vault.total) / 1e9);
  $('vault-share').textContent = format(Number(deposit) / 1e9);
  $('address').href = explorer('address/' + selected);
  $('refresh').onclick = () => run(async () => { await refresh(); status('Vault updated.'); });
  $('share').onclick = () => run(async () => { await navigator.clipboard.writeText(location.href); status('Invite link copied.'); });
  if ($('fund')) $('fund').onsubmit = event => {
    event.preventDefault();
    const action = Number(event.submitter.value);
    const value = new FormData(event.currentTarget).get('amount');
    run(async () => {
      if (!/^\d+(\.\d{1,9})?$/.test(value)) throw new Error('Enter a SOL amount with up to 9 decimal places.');
      const [whole, decimal = ''] = value.split('.');
      const amount = BigInt(whole) * 1000000000n + BigInt(decimal.padEnd(9,'0'));
      const payload = Buffer.alloc(8);
      payload.writeBigUInt64LE(amount);
      if (action === 7) {
        if (!user?.equals(vault.manager) || amount <= 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Enter a valid reserve amount.');
        const transfer = SystemProgram.transfer({fromPubkey:user,toPubkey:selected,lamports:Number(amount)});
        await transact(selected, 7, payload, false, transfer);
      } else await transact(selected, action, payload, true);
      await refresh();
    });
  };
  if ($('position')) $('position').onclick = () => run(async () => {
    const values = vault.details.legs.map(([symbol, side]) => executionQuote(symbol, vault.open ? -side : side));
    if (!values.every(Number.isFinite)) throw new Error('A fresh Phoenix bid or ask is missing. Try again once every market has a quote.');
    if (!vault.open) {
      validatePaperLeverage(vault.details, vault.total);
      const entries = vault.details.legs.map(([symbol, side], i) => `${side === 1 ? 'Long' : 'Short'} ${symbol} ${legLeverage(vault.details, i)}x · ${usd(values[i])}`);
      if (!window.confirm(['Lock these paper entry prices and close deposits?', ...entries].join('\n'))) return;
    }
    const payload = {values};
    let encoded = Buffer.from(JSON.stringify(payload));
    if (vault.open) {
      const returns = paperReturn(vault, payload.values);
      const bps = Math.max(-10000, Math.min(10000, Math.round(returns * 10000)));
      const required = vault.total * BigInt(Math.max(0, bps)) / 10000n;
      if (required > BigInt(vault.reserve)) throw new Error('Add ' + Number(required - BigInt(vault.reserve)) / 1e9 + ' Devnet SOL to fund the simulated profit before closing.');
      const settlement = Buffer.alloc(2);
      settlement.writeInt16LE(bps);
      encoded = Buffer.concat([settlement, encodeTradeEvent(payload, vault.exitSpace)]);
    }
    await transact(selected, vault.open ? 4 : 3, encoded);
    await refresh();
    void listVaults();
  });
  updatePnl();
}

function showCreateStep(step) {
  createStep = step;
  const panels = $('create').querySelectorAll('[data-create-step]');
  panels.forEach((panel, index) => {
    panel.hidden = index !== step;
  });
  $('create').querySelectorAll('.create-progress li').forEach((item, index) => {
    item.hidden = index === 0 && Boolean(editingPool);
    if (index === step) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  });
  $('create-back').hidden = step <= (editingPool ? 1 : 0);
  $('create-next').textContent = step === 2 ? editingPool ? 'Save basket' : 'Create pool' : 'Continue';
  $('create-status').textContent = '';
  $('create-body').scrollTop = 0;
  const panel = panels[step];
  (panel.querySelector('input') ?? panel).focus({preventScroll:true});
}

function openCreateForm() {
  $('create-title').textContent = editingPool ? 'Edit basket' : 'Create a pool';
  $('rebalance-note').hidden = !(editingPool && vault.open);
  $('market-search').value = '';
  $('preview-size').value = editingPool ? Number(vault.total) / 1e9 : 10;
  $('create-receipt').replaceChildren();
  renderBasket();
  $('create-dialog').showModal();
  showCreateStep(editingPool ? 1 : 0);
}

$('create-back').onclick = () => showCreateStep(createStep - 1);
$('create').onsubmit = event => {
  event.preventDefault();
  const {name, fee} = event.currentTarget.elements;
  if (busy) return;
  if (createStep === 0) {
    name.value = name.value.trim();
    if (name.reportValidity() && fee.reportValidity()) showCreateStep(1);
    return;
  }
  if (!basket.size) {
    if (createStep !== 1) showCreateStep(1);
    $('create-status').textContent = 'Add at least one market.';
    return;
  }
  if (createStep === 1) {
    showCreateStep(2);
    return;
  }
  const form = new FormData(event.currentTarget);
  run(async () => {
    requireProgram();
    const legs = [...basket];
    const w = legs.map(([symbol]) => weights.get(symbol));
    if (!w.every(value => Number.isInteger(value) && value >= 1 && value <= 100)
        || w.reduce((sum, value) => sum + value, 0) !== 100) throw new Error('Allocations must add up to 100%.');
    const details = {name:form.get('name').trim(), legs, w};
    const leverage = legs.map(([symbol]) => leverageByMarket.get(symbol) ?? 1);
    if (leverage.some((value, index) => value > marketMaxLeverage(markets.get(legs[index][0])))) {
      throw new Error('Choose leverage within the current Phoenix market limits.');
    }
    if (leverage.some(value => value > 1)) details.l = leverage;
    if (!editingPool || !vault.open) {
      const preview = legs.map(([symbol]) => fresh(symbol)?.value);
      if (preview.every(value => Number.isFinite(value) && value > 0)) details.preview = preview;
    }
    if (!details.name) throw new Error('Enter a vault name.');
    const encoded = encoder.encode(JSON.stringify(details));
    if (encoded.length > 460) throw new Error('Shorten the vault name or basket.');
    if (editingPool) {
      if (selected?.toBase58() !== editingPool || !user?.equals(vault.manager) || vault.settled) throw new Error('Only the manager can edit an unsettled pool.');
      let entry = Buffer.alloc(0);
      if (vault.open) {
        const exits = vault.details.legs.map(([symbol, side]) => executionQuote(symbol, -side));
        const values = legs.map(([symbol, side]) => executionQuote(symbol, side));
        if (![...exits,...values].every(Number.isFinite)) throw new Error('Wait for fresh Phoenix quotes for every market.');
        const checkpoint = Number(paperReturn(vault, exits).toFixed(8));
        validatePaperLeverage(details, vault.initialTotal, checkpoint);
        if (!window.confirm(`Rebalance at a ${(checkpoint * 100).toFixed(2)}% cumulative paper return? This locks new entry prices.`)) return;
        entry = encodeTradeEvent({values, checkpoint, exits}, (900 - 45 - encoded.length) / 2);
        if (entry.length > (900 - 45 - encoded.length) / 2) throw new Error('This basket uses too much space. Use fewer markets.');
      }
      const length = Buffer.alloc(2);
      length.writeUInt16LE(encoded.length);
      await transact(selected, 7, Buffer.concat([length,Buffer.from(encoded),entry]));
      $('create-dialog').close();
      await refresh();
      void listVaults();
      return;
    }
    if (!user) await connect();
    const seed = crypto.getRandomValues(new Uint8Array(8));
    const [address] = PublicKey.findProgramAddressSync([Buffer.from('vault'),user.toBuffer(),seed],program);
    const settings = Buffer.alloc(10);
    settings.writeUInt16LE(Math.round(Number(form.get('fee')) * 100), 8);
    await transact(address,0,Buffer.concat([Buffer.from(seed),Buffer.from([Number(form.get('visibility'))]),settings,Buffer.from(encoded)]));
    $('create-dialog').close();
    await load(address);
    event.target.reset();
    basket.clear();
    leverageByMarket.clear();
    renderBasket();
    void listVaults();
  });
};
$('connect').onclick = () => run(connect);
$('open-guide').onclick = () => $('guide-dialog').showModal();
$('open-practice-pool').onclick = () => {
  $('guide-dialog').close();
  run(() => load(practicePool));
};
$('open-create').onclick = () => {
  editingPool = null;
  const form = $('create');
  form.reset();
  basket.clear();
  leverageByMarket.clear();
  equalWeights();
  openCreateForm();
};
function renderPicker() {
  const query = $('market-search').value.trim().toLowerCase();
  const matching = [...markets.values()].filter(market =>
    !basket.has(market.symbol) && [market.symbol, market.metadata?.name, market.metadata?.assetClass]
      .some(value => value?.toLowerCase().includes(query)));
  const results = $('market-results');
  results.replaceChildren();
  if (!markets.size) { results.textContent = 'Phoenix markets unavailable.'; return; }
  if (basket.size >= 8) { results.textContent = 'Basket full. Remove a perp to add another.'; return; }
  if (!matching.length) { results.textContent = 'No matching markets.'; return; }
  matching.sort((a, b) => Number(b.symbol.toLowerCase() === query) - Number(a.symbol.toLowerCase() === query));
  for (const market of matching) {
    const item = document.createElement('button');
    item.dataset.slot = 'button';
    item.type = 'button';
    const identity = document.createElement('span');
    const symbol = document.createElement('strong');
    symbol.textContent = market.symbol;
    identity.append(symbol);
    const name = market.metadata?.name;
    if (name && name !== market.symbol) identity.append(' · ' + name);
    const limit = document.createElement('small');
    limit.textContent = marketMaxLeverage(market) + 'x max' + (market.isolatedOnly ? ' · Isolated only' : '');
    identity.append(limit);
    const add = document.createElement('span');
    add.className = 'market-add';
    add.textContent = '+ Add';
    item.append(identity, add);
    item.onclick = () => {
      basket.set(market.symbol, 1);
      $('create-status').textContent = '';
      equalWeights();
      renderBasket();
      $('market-search').focus();
      $('market-search').select();
    };
    results.append(item);
  }
}
function renderBasket() {
  $('picked-markets').replaceChildren(...[...basket.keys()].map(symbol => {
    const item = document.createElement('li');
    const remove = document.createElement('button');
    remove.dataset.slot = 'button';
    remove.type = 'button';
    remove.textContent = symbol + ' ×';
    remove.setAttribute('aria-label', 'Remove ' + symbol);
    remove.onclick = () => {
      basket.delete(symbol);
      leverageByMarket.delete(symbol);
      equalWeights();
      renderBasket();
      $('market-search').focus();
    };
    item.append(remove);
    return item;
  }));
  renderAllocationEditor();
  $('basket-list').replaceChildren(...[...basket].map(([symbol, side], index) => {
    const row = document.createElement('li');
    row.className = 'basket-item';
    row.dataset.color = String(index % 8);
    const name = document.createElement('strong');
    name.textContent = symbol;
    const direction = document.createElement('div');
    direction.className = 'side-switch';
    direction.setAttribute('role', 'group');
    direction.setAttribute('aria-label', symbol + ' direction');
    for (const [value, label] of [[1, 'Long'], [-1, 'Short']]) {
      const option = document.createElement('button');
      option.dataset.slot = 'button';
      option.type = 'button';
      option.textContent = label;
      option.dataset.side = value;
      option.setAttribute('aria-pressed', String(value === side));
      option.onclick = () => {
        basket.set(symbol, value);
        for (const button of direction.children) {
          button.setAttribute('aria-pressed', String(button === option));
        }
        updateEntryEstimates();
      };
      direction.append(option);
    }
    const quote = document.createElement('small');
    quote.dataset.quote = symbol;
    const weight = document.createElement('span');
    weight.className = 'allocation-value';
    weight.dataset.allocation = symbol;
    weight.textContent = weights.get(symbol) + '%';
    const market = markets.get(symbol);
    const leverage = document.createElement('select');
    leverage.dataset.slot = 'select';
    leverage.setAttribute('aria-label', symbol + ' leverage');
    const currentLeverage = leverageByMarket.get(symbol) ?? 1;
    const maxLeverage = Math.min(255, marketMaxLeverage(market));
    for (let value = 1; value <= maxLeverage; value++) {
      leverage.add(new Option(value + 'x', value));
    }
    if (currentLeverage > maxLeverage) {
      const unavailable = new Option(currentLeverage + 'x (unavailable)', currentLeverage);
      unavailable.disabled = true;
      leverage.add(unavailable);
    }
    leverage.value = currentLeverage;
    leverage.onchange = () => {
      leverageByMarket.set(symbol, Number(leverage.value));
      updateBasketPreview();
    };
    const estimate = document.createElement('div');
    estimate.className = 'basket-estimate';
    const leverageLabel = document.createElement('label');
    leverageLabel.append('Leverage', leverage);
    const limits = document.createElement('small');
    limits.id = 'leverage-limit-' + index;
    limits.textContent = market ? maxLeverage + 'x market max' : 'Market limits unavailable';
    if (market?.isolatedOnly) limits.textContent += ' · Isolated only on Phoenix';
    leverage.setAttribute('aria-describedby', limits.id);
    const exposure = document.createElement('small');
    exposure.dataset.exposure = symbol;
    estimate.append(leverageLabel, limits, exposure, quote);
    row.append(name, direction, weight, estimate);
    return row;
  }));
  updateBasketPreview();
  renderPicker();
  syncBooks();
  updateMarkets();
  void rest();
}
function updateBasketPreview() {
  const size = $('preview-size').valueAsNumber;
  for (const exposure of $('basket-list').querySelectorAll('[data-exposure]')) {
    const symbol = exposure.dataset.exposure;
    const assigned = size * weights.get(symbol) / 100;
    const position = assigned * (leverageByMarket.get(symbol) ?? 1);
    exposure.textContent = Number.isFinite(size) && size >= 0
      ? `${format(assigned)} Devnet SOL allocated → ${format(position)} Devnet SOL exposure`
      : 'Enter a pool size to preview exposure.';
  }
}
$('preview-size').oninput = updateBasketPreview;

function renderAllocationEditor() {
  const root = $('allocation-editor');
  const symbols = [...basket.keys()];
  root.replaceChildren();
  if (!symbols.length) return;
  const title = document.createElement('div');
  title.className = 'allocation-editor-title';
  title.textContent = 'Split your pool';
  const bar = document.createElement('div');
  bar.className = 'allocation-bar';
  const segments = symbols.map((symbol, index) => {
    const segment = document.createElement('div');
    segment.className = 'allocation-segment';
    segment.style.setProperty('--segment', index);
    segment.setAttribute('aria-hidden', 'true');
    const text = document.createElement('span');
    text.className = 'allocation-segment-label';
    const name = document.createElement('strong');
    name.textContent = symbol;
    const amount = document.createElement('span');
    amount.className = 'allocation-segment-value';
    text.append(name, amount);
    segment.append(text);
    bar.append(segment);
    return segment;
  });
  const handles = symbols.slice(0, -1).map((symbol, index) => {
    const next = symbols[index + 1];
    const handle = document.createElement('button');
    handle.dataset.slot = 'button';
    handle.type = 'button';
    handle.className = 'allocation-handle';
    handle.setAttribute('role', 'slider');
    handle.setAttribute('aria-label', `Adjust ${symbol} and ${next} allocations`);
    const setWeight = value => {
      const total = weights.get(symbol) + weights.get(next);
      const first = Math.max(1, Math.min(total - 1, Math.round(value)));
      weights.set(symbol, first);
      weights.set(next, total - first);
      paint();
    };
    handle.onpointerdown = event => {
      event.preventDefault();
      handle.focus();
      handle.setPointerCapture(event.pointerId);
      const move = current => {
        const bounds = bar.getBoundingClientRect();
        const preceding = symbols.slice(0, index).reduce((sum, item) => sum + weights.get(item), 0);
        setWeight((current.clientX - bounds.left) / bounds.width * 100 - preceding);
      };
      handle.onpointermove = move;
      handle.onpointerup = handle.onpointercancel = () => { handle.onpointermove = null; };
      move(event);
    };
    handle.onkeydown = event => {
      const step = event.shiftKey ? 10 : 1;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') setWeight(weights.get(symbol) - step);
      else if (event.key === 'ArrowRight' || event.key === 'ArrowUp') setWeight(weights.get(symbol) + step);
      else if (event.key === 'Home') setWeight(1);
      else if (event.key === 'End') setWeight(weights.get(symbol) + weights.get(next) - 1);
      else return;
      event.preventDefault();
    };
    bar.append(handle);
    return handle;
  });
  const hint = document.createElement('p');
  hint.className = 'allocation-hint';
  hint.textContent = 'Drag the dividers or use the arrow keys to adjust the split.';
  if (symbols.length > 1) root.append(title, bar, hint);
  function paint() {
    let cumulative = 0;
    symbols.forEach((symbol, index) => {
      const value = weights.get(symbol);
      segments[index].style.width = value + '%';
      segments[index].querySelector('.allocation-segment-value').textContent = value + '%';
      cumulative += value;
      const label = [...$('basket-list').querySelectorAll('[data-allocation]')].find(item => item.dataset.allocation === symbol);
      if (label) label.textContent = value + '%';
      if (handles[index]) {
        handles[index].style.left = cumulative + '%';
        handles[index].setAttribute('aria-valuemin', '1');
        handles[index].setAttribute('aria-valuemax', String(value + weights.get(symbols[index + 1]) - 1));
        handles[index].setAttribute('aria-valuenow', String(value));
        handles[index].setAttribute('aria-valuetext', `${symbol} ${value}%, ${symbols[index + 1]} ${weights.get(symbols[index + 1])}%`);
      }
    });
    updateBasketPreview();
  }
  paint();
}
function applyPoolFilters() {
  const search = $('pool-search').value.trim().toLowerCase();
  const filter = $('pool-filter').value;
  const rows = [...document.querySelectorAll('#directory .pool-row, #featured-pool .featured-pool')];
  for (const row of rows) {
    row.hidden = (filter !== 'all' && row.dataset.stage !== filter)
      || !row.dataset.search.includes(search);
  }
  $('pool-filter-empty').hidden = rows.length === 0 || rows.some(row => !row.hidden);
}
$('pool-search').oninput = applyPoolFilters;
$('pool-filter').onchange = applyPoolFilters;

function allocationStrip(details, limit = 4) {
  const list = document.createElement('ul');
  list.className = 'allocation-strip';
  details.legs.map((leg, index) => ({leg, index}))
    .sort((a, b) => allocation(details, b.index) - allocation(details, a.index))
    .slice(0, limit).forEach(({leg:[symbol, side], index}) => {
    const leg = document.createElement('li');
    leg.style.setProperty('--market-color', marketColors[index % marketColors.length]);
    const name = document.createElement('strong');
    name.textContent = symbol;
    const weight = document.createElement('small');
    weight.textContent = (side === 1 ? 'Long' : 'Short') + ' · ' + legLeverage(details, index) + 'x · ' + format(allocation(details, index) * 100) + '%';
    leg.append(name, weight);
    list.append(leg);
  });
  return list;
}

function allocationChart(details) {
  const container = document.createElement('div');
  container.className = 'allocation-chart';
  const chart = document.createElement('div');
  chart.className = 'allocation-pie';
  chart.setAttribute('aria-hidden', 'true');
  let offset = 0;
  const stops = details.legs.map((_, index) => {
    const start = offset;
    const percentage = allocation(details, index) * 100;
    offset += percentage;
    if (percentage >= 10) {
      const angle = (start + percentage / 2) * Math.PI / 50 - Math.PI / 2;
      const radius = percentage >= 99.99 ? 0 : .32;
      const text = document.createElement('span');
      text.className = 'allocation-pie-label';
      text.style.left = (50 + Math.cos(angle) * radius * 100) + '%';
      text.style.top = (50 + Math.sin(angle) * radius * 100) + '%';
      text.textContent = format(percentage) + '%';
      chart.append(text);
    }
    return `${marketColors[index % marketColors.length]} ${start}% ${offset}%`;
  });
  chart.style.background = `conic-gradient(${stops.join(', ')})`;
  const list = document.createElement('ul');
  list.className = 'allocation-legend';
  details.legs.forEach(([symbol, side], index) => {
    const item = document.createElement('li');
    const swatch = document.createElement('span');
    swatch.className = 'allocation-legend-swatch';
    swatch.style.background = marketColors[index % marketColors.length];
    swatch.setAttribute('aria-hidden', 'true');
    const label = document.createElement('span');
    label.textContent = `${symbol} · ${side === 1 ? 'Long' : 'Short'} · ${legLeverage(details, index)}x`;
    const weight = document.createElement('strong');
    weight.textContent = `${format(allocation(details, index) * 100)}%`;
    item.append(swatch, label, weight);
    list.append(item);
  });
  container.append(chart, list);
  return container;
}

async function listVaults() {
  const directory = $('directory');
  if (!program) { directory.textContent = 'Vaults will appear here after the devnet program is configured.'; return; }
  $('pool-filter-empty').hidden = true;
  directory.textContent = 'Loading pools…';
  $('featured-pool').replaceChildren();
  featuredPerformance = null;
  listedPerformance.clear();
  try {
    const accounts = await rpc.getProgramAccounts(program, {filters:[{dataSize:vaultSize},{memcmp:{offset:900,bytes:'1'}}]});
    directory.replaceChildren();
    for (const {pubkey, account} of accounts.sort((a, b) => a.account.data[32] - b.account.data[32])) {
      if (archivedDemoPools.has(pubkey.toBase58())) continue;
      const data = account.data;
      let details;
      try { details = readJson(data.subarray(43,43+data.readUInt16LE(41))); } catch { continue; }
      if (typeof details?.name !== 'string' || !Array.isArray(details.legs)) continue;
      const row = document.createElement('article');
      const amount = format(Number(data.readBigUInt64LE(33)) / 1e9);
      row.className = 'pool-row';
      row.dataset.slot = 'card';
      const stage = poolStage(data[32] === 1, data[32] === 2);
      const title = document.createElement('h3');
      title.textContent = details.name;
      const marketNames = details.legs.map(([symbol, side], index) => `${side === 1 ? 'Long' : 'Short'} ${symbol} ${legLeverage(details, index)}x`).join(' · ');
      row.dataset.stage = stage.kind;
      row.dataset.search = (details.name + ' ' + marketNames).toLowerCase();
      const identity = document.createElement('div');
      identity.className = 'pool-card-heading';
      const status = document.createElement('span');
      status.className = `pool-stage ${stage.kind}`;
      status.dataset.slot = 'badge';
      status.textContent = stage.label;
      const address = pubkey.toBase58();
      const start = 43 + data.readUInt16LE(41);
      const size = data.readUInt16LE(start);
      let entry;
      try { if (size) entry = readJson(data.subarray(start + 2, start + 2 + size)); } catch { /* Invalid entry. */ }
      const performanceData = {details, entry, open:data[32] === 1, settled:data[32] === 2, performance:data.readInt16LE(1118)};
      const rowReturn = document.createElement('span');
      rowReturn.className = 'pool-performance pool-row-return';
      if (address === featuredPool) {
        const card = document.createElement('article');
        card.className = 'featured-pool';
        card.dataset.stage = row.dataset.stage;
        card.dataset.search = row.dataset.search;
        const title = document.createElement('h3');
        title.textContent = details.name;
        const action = document.createElement('button');
        action.dataset.slot = 'button';
        action.type = 'button';
        action.textContent = stage.kind === 'funding' ? 'Join pool' : 'View pool';
        action.onclick = () => run(() => load(featuredPool));
        const header = document.createElement('div');
        header.className = 'featured-heading';
        header.append(title, status.cloneNode(true));
        featuredPerformance = performanceData;
        const performance = document.createElement('p');
        performance.id = 'featured-performance';
        performance.className = 'pool-performance';
        card.append(header, allocationStrip(details), performance, action);
        $('featured-pool').replaceChildren(card);
        continue;
      }

      listedPerformance.set(address, {target:rowReturn, pool:performanceData});
      const balance = document.createElement('span');
      balance.textContent = amount + ' Devnet SOL';
      balance.className = 'pool-row-balance';
      identity.append(title, status);
      const stats = document.createElement('div');
      stats.className = 'pool-card-stats';
      stats.append(balance, rowReturn);
      const action = document.createElement('button');
      action.dataset.slot = 'button';
      action.type = 'button';
      action.textContent = stage.kind === 'funding' ? 'Join pool' : 'View pool';
      action.setAttribute('aria-label', action.textContent + ' · ' + details.name);
      action.onclick = () => run(() => load(address));
      row.append(identity, allocationStrip(details, 3), stats, action);
      directory.append(row);
    }
    if (!directory.childElementCount && !$('featured-pool').childElementCount) directory.textContent = 'No public pools yet.';
    applyPoolFilters();
    syncBooks();
    updatePnl();
    void rest();
  } catch { directory.textContent = 'Could not load public pools. Try refreshing.'; }
}
$('reload-directory').onclick = listVaults;
$('market-search').oninput = renderPicker;
$('market-search').onkeydown = event => {
  if (event.key !== 'Enter' || event.isComposing) return;
  event.preventDefault();
  if (event.currentTarget.value.trim()) $('market-results').querySelector('button')?.click();
};
$('market-results').textContent = 'Loading markets…';
fetch(api + '/v1/view/exchange/markets', {signal: AbortSignal.timeout(10000)})
  .then(response => { if (!response.ok) throw new Error(); return response.json(); })
  .then(list => { for (const market of list) markets.set(market.symbol, market); renderBasket(); })
  .catch(renderPicker);
void listVaults();
const invite = new URLSearchParams(location.search).get('vault');
if (invite) run(() => load(invite));
updateMarkets();
rest();
stream();
setInterval(rest, 10000);
