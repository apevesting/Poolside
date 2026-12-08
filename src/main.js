import { getWallets } from '@wallet-standard/app';
import { SOLANA_DEVNET_CHAIN } from '@solana/wallet-standard-chains';
import { SolanaSignTransaction, SolanaSignAndSendTransaction } from '@solana/wallet-standard-features';
import bs58 from 'bs58';
import { Connection, PublicKey, SystemProgram, Transaction, TransactionInstruction } from '@solana/web3.js';
import { Buffer } from 'buffer';
import './style.css';
globalThis.Buffer ??= Buffer;

const api = 'https://perp-api.phoenix.trade';
const rpc = new Connection(import.meta.env.VITE_SOLANA_RPC || 'https://api.devnet.solana.com', 'confirmed');
const program = import.meta.env.VITE_VAULT_PROGRAM_ID ? new PublicKey(import.meta.env.VITE_VAULT_PROGRAM_ID) : null;
const wallets = getWallets();
const devnetGenesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
let activeWallet, activeAccount, stopWalletEvents;
const featured = ['SOL', 'BTC', 'ETH'];
const basket = new Map();
const markets = new Map();
const prices = new Map();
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
<header><div class="actions"><a class="brand" href="./"><img src="/poolside.svg" alt="" width="28" height="28">Poolside</a><span class="badge">Devnet</span></div><nav><a class="faucet" href="https://faucet.solana.com/" target="_blank" rel="noopener noreferrer">Devnet SOL faucet ↗</a><button id="connect">Connect wallet</button></nav></header>
<main>
<section class="hero"><div><h1>Pool your funds. Pick your side.</h1><p class="intro">Build a basket with friends, pool test SOL, and paper trade on live Phoenix prices.</p><a class="cta" href="#vaults">Explore vaults</a></div>
<aside class="board"><div class="board-title"><span>Phoenix markets</span><small id="feed">Connecting</small></div><div id="quotes"></div></aside></section>
<section id="vaults"><div class="directory"><h2>Public vaults</h2><button id="reload-directory">Refresh</button></div><div id="directory"></div><div class="workspace"><form id="create"><h3>Create a vault</h3><label>Vault name<input name="name" maxlength="32" required></label><label>Visibility<select name="visibility"><option value="0">Public</option><option value="1">Private · invited wallets only</option></select></label><div class="vault-settings"><label>Cooldown (minutes)<input name="cooldown" type="number" min="0" max="43200" step="1" value="5" required></label><label>Withdrawal fee (%)<input name="fee" type="number" min="0" max="10" step="0.01" value="0" required></label></div><fieldset><legend>Basket</legend><label>Search Phoenix markets<input id="market-search" placeholder="Symbol, name, or asset class" autocomplete="off"></label><div id="market-results"></div><ul id="basket-list"></ul></fieldset><button>Create vault</button></form>
<div class="panel"><form id="load"><h3>Open a vault</h3><label>Vault address<input name="address" placeholder="Paste a vault address" required></label><button>Load vault</button></form><div id="vault"></div></div></div><p id="status" role="status" aria-live="polite"></p><div id="receipt"></div></section></main>
<dialog id="wallet-dialog" aria-labelledby="wallet-title"><h2 id="wallet-title">Connect a devnet wallet</h2><div id="wallet-options"></div><form method="dialog"><button>Cancel</button></form></dialog><footer><strong class="brand"><img src="/poolside.svg" alt="" width="28" height="28">Poolside</strong><span>Devnet SOL deposits. Paper trades at Phoenix prices.</span></footer>`;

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
  const wanted = new Set([...basket.keys(), ...(vault?.details.legs.map(([symbol]) => symbol) ?? [])]);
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
  updateEntryEstimates();
}
function record(symbol, value, source, slot) {
  if (!Number.isFinite(value) || value <= 0) return;
  const current = fresh(symbol);
  if (source === 'mark' && current?.source === 'mid' || current && slot < current.slot) return;
  prices.set(symbol, {value, source, slot, time: Date.now()});
}
async function rest() {
  await Promise.allSettled([...new Set([...featured, ...basket.keys(), ...(vault?.details.legs.map(([symbol]) => symbol) ?? [])])].filter(symbol => fresh(symbol)?.source !== 'mid').map(async symbol => {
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

function status(message) { $('status').textContent = message; }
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
    cooldown: Number(data.readBigUInt64LE(1100)),
    fee: data.readUInt16LE(1108),
    unlock: Number(data.readBigUInt64LE(1110)) * 1000,
    performance: data.readInt16LE(1118),
    initialTotal: data.readBigUInt64LE(1120),
    openedAt: Number(data.readBigUInt64LE(1128)) * 1000,
    reserve: Math.max(0, account.lamports - await rpc.getMinimumBalanceForRentExemption(vaultSize) - Number(data.readBigUInt64LE(33))),
    private: data[900] === 1,
    invited: user && Array.from({length: 6}, (_, index) => data.subarray(901+32*index,933+32*index)).some(member => member.equals(user.toBuffer())),
    total: data.readBigUInt64LE(33),
    details: readJson(data.subarray(43,start)),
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
}
function updatePnl() {
  const target = $('pnl');
  if (!target || !vault?.entry) return;
  const exit = vault.open ? vault.details.legs.map(([symbol, side]) => executionQuote(symbol, -side)) : vault.exit?.values;
  if (!exit?.every(Number.isFinite)) { target.textContent = 'Waiting for Phoenix prices'; return; }
  const legs = vault.details.legs;
  const returns = vault.settled ? vault.performance / 10000 : legs.reduce((sum, [,side], index) => sum + side * (exit[index] / vault.entry.values[index] - 1), 0) / legs.length;
  const percent = (returns >= 0 ? '+' : '') + (returns * 100).toFixed(2) + '%';
  target.textContent = percent + (vault.open ? ' paper return so far' : ' paper return at close');
  if (vault.open && deposit > 0n) {
    target.textContent += ' · Your paper gain/loss: ' + format(Number(deposit) / 1e9 * returns) + ' test SOL';
  }
}
function renderVault() {
  const target = $('vault');
  const owner = user?.equals(vault.manager);
  const redeemable = vault.settled && deposit > 0n;
  const gross = deposit * BigInt(10000 + vault.performance) / 10000n;
  const payout = gross - gross * BigInt(vault.fee) / 10000n;
  target.innerHTML = `<hr><h3 id="vault-name"></h3><small>${vault.private ? 'Private · invited wallets only' : 'Public'}</small><p id="vault-legs"></p><p><strong id="vault-total"></strong> test SOL pooled · <span id="vault-share"></span> yours</p>
  <div class="actions"><button id="share">Copy invite link</button><button id="refresh">Refresh vault</button><a id="address" target="_blank" rel="noopener">Explorer ↗</a></div>
  <p id="terms"></p>${vault.entry ? '<p id="initial-balance"></p><ul id="entry-log"></ul>' : ''}<form id="fund"><label>Amount in devnet SOL<input name="amount" type="number" min="0.000000001" step="0.000000001" required></label><div class="actions"><button value="1" ${vault.open || vault.settled || (vault.private && !vault.invited && !user?.equals(vault.manager)) ? 'disabled' : ''}>Deposit</button><button value="2" ${vault.open || vault.settled ? 'disabled' : ''}>Withdraw</button>${owner && !vault.settled ? '<button value="7">Fund payouts</button>' : ''}</div></form>
  ${vault.private && user?.equals(vault.manager) ? '<form id="invite-wallet"><label>Invite a wallet<input name="wallet" required></label><button>Allow wallet</button></form>' : ''}
  <p id="pnl"></p>
  ${owner && !vault.settled ? `<button id="position">${vault.open ? 'Close paper basket' : 'Open paper basket'}</button>` : ''}
  ${redeemable ? '<button id="redeem">Withdraw settlement</button><p id="payout"></p>' : ''}
  ${owner && vault.total === 0n && vault.reserve > 0 ? '<button id="sweep">Withdraw reserve and fees</button>' : ''}`;
  $('terms').textContent = (vault.cooldown / 60) + ' min cooldown · ' + (vault.fee / 100) + '% withdrawal fee'
    + (vault.settled ? ' · Unlocks ' + new Date(vault.unlock).toLocaleString() : ' · ' + format(vault.reserve / 1e9) + ' test SOL payout reserve');
  if ($('redeem')) {
    $('payout').textContent = 'Your payout: ' + format(Number(payout) / 1e9) + ' test SOL after fees';
    $('redeem').onclick = () => run(async () => {
      if (Date.now() < vault.unlock) throw new Error('The withdrawal cooldown is still active.');
      await transact(selected, 2, Buffer.alloc(8), true);
      await refresh();
    });
  }
  if ($('sweep')) $('sweep').onclick = () => run(async () => {
    await transact(selected, 6, new Uint8Array());
    await refresh();
  });
  $('vault-name').textContent = vault.details.name;
  if (vault.entry) {
    $('initial-balance').textContent = 'Opened with ' + format(Number(vault.initialTotal) / 1e9) + ' test SOL on ' + new Date(vault.openedAt).toLocaleString();
    $('entry-log').replaceChildren(...vault.details.legs.map(([symbol, side], index) => {
      const row = document.createElement('li');
      const allocation = Number(vault.initialTotal) / 1e9 / vault.details.legs.length;
      const exit = vault.exit ? ' → ' + usd(vault.exit.values[index]) : '';
      row.textContent = (side === 1 ? 'Long ' : 'Short ') + symbol + ' · ' + usd(vault.entry.values[index]) + exit + ' · ' + format(allocation) + ' test SOL allocated';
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
  $('vault-legs').textContent = vault.details.legs.map(([symbol,side]) => (side === 1 ? 'Long ' : 'Short ') + symbol).join(' / ');
  $('vault-total').textContent = format(Number(vault.total) / 1e9);
  $('vault-share').textContent = format(Number(deposit) / 1e9);
  $('address').href = explorer('address/' + selected);
  $('refresh').onclick = () => run(async () => { await refresh(); status('Vault updated.'); });
  $('share').onclick = () => run(async () => { await navigator.clipboard.writeText(location.href); status('Invite link copied.'); });
  $('fund').onsubmit = event => {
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
    const payload = {values};
    let encoded = Buffer.from(JSON.stringify(payload));
    if (vault.open) {
      const returns = vault.details.legs.reduce((sum, [, side], i) => sum + side * (payload.values[i] / vault.entry.values[i] - 1), 0) / values.length;
      const bps = Math.max(-10000, Math.min(10000, Math.round(returns * 10000)));
      const required = vault.total * BigInt(Math.max(0, bps)) / 10000n;
      if (required > BigInt(vault.reserve)) throw new Error('Add ' + Number(required - BigInt(vault.reserve)) / 1e9 + ' test SOL to fund the simulated profit before closing.');
      const settlement = Buffer.alloc(2);
      settlement.writeInt16LE(bps);
      encoded = Buffer.concat([settlement, encoded]);
    }
    await transact(selected, vault.open ? 4 : 3, encoded);
    await refresh();
  });
  updatePnl();
}

$('create').onsubmit = event => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  run(async () => {
    requireProgram();
    const legs = [...basket];
    if (!legs.length) throw new Error('Add at least one market.');
    const details = {name:form.get('name').trim(), legs};
    if (!details.name) throw new Error('Enter a vault name.');
    const encoded = encoder.encode(JSON.stringify(details));
    if (encoded.length > 460) throw new Error('Shorten the vault name or basket.');
    if (!user) await connect();
    const seed = crypto.getRandomValues(new Uint8Array(8));
    const [address] = PublicKey.findProgramAddressSync([Buffer.from('vault'),user.toBuffer(),seed],program);
    const settings = Buffer.alloc(10);
    settings.writeBigUInt64LE(BigInt(form.get('cooldown')) * 60n);
    settings.writeUInt16LE(Math.round(Number(form.get('fee')) * 100), 8);
    await transact(address,0,Buffer.concat([Buffer.from(seed),Buffer.from([Number(form.get('visibility'))]),settings,Buffer.from(encoded)]));
    await load(address);
    void listVaults();
  });
};
$('load').onsubmit = event => {
  event.preventDefault();
  const address = new FormData(event.currentTarget).get('address').trim();
  run(async () => { await load(address); status('Vault loaded.'); });
};
$('connect').onclick = () => run(connect);
function renderPicker() {
  const query = $('market-search').value.trim().toLowerCase();
  const matching = [...markets.values()].filter(market =>
    !basket.has(market.symbol) && [market.symbol, market.metadata?.name, market.metadata?.assetClass]
      .some(value => value?.toLowerCase().includes(query)));
  const results = $('market-results');
  results.replaceChildren();
  if (!markets.size) { results.textContent = 'Phoenix markets unavailable.'; return; }
  if (!matching.length) { results.textContent = 'No matching markets.'; return; }
  for (const market of matching) {
    const item = document.createElement('button');
    item.type = 'button';
    const name = market.metadata?.name;
    item.textContent = name && name !== market.symbol ? market.symbol + ' · ' + name : market.symbol;
    item.disabled = basket.size >= 8;
    item.onclick = () => { basket.set(market.symbol, 1); renderBasket(); };
    results.append(item);
  }
}
function renderBasket() {
  $('basket-list').replaceChildren(...[...basket].map(([symbol, side]) => {
    const row = document.createElement('li');
    const name = document.createElement('strong');
    name.textContent = symbol;
    const direction = document.createElement('div');
    direction.className = 'side-switch';
    direction.setAttribute('role', 'group');
    direction.setAttribute('aria-label', symbol + ' direction');
    for (const [value, label] of [[1, 'Long'], [-1, 'Short']]) {
      const option = document.createElement('button');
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
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove-leg';
    remove.textContent = '×';
    remove.setAttribute('aria-label', 'Remove ' + symbol);
    remove.onclick = () => { basket.delete(symbol); renderBasket(); };
    const quote = document.createElement('small');
    quote.dataset.quote = symbol;
    row.append(name, direction, remove, quote);
    return row;
  }));
  renderPicker();
  syncBooks();
  updateMarkets();
  void rest();
}
async function listVaults() {
  const directory = $('directory');
  if (!program) { directory.textContent = 'Vaults will appear here after the devnet program is configured.'; return; }
  directory.textContent = 'Loading vaults…';
  try {
    const accounts = await rpc.getProgramAccounts(program, {filters:[{dataSize:vaultSize},{memcmp:{offset:900,bytes:'1'}}]});
    directory.replaceChildren();
    for (const {pubkey, account} of accounts) {
      const data = account.data;
      let details;
      try { details = readJson(data.subarray(43,43+data.readUInt16LE(41))); } catch { continue; }
      if (typeof details?.name !== 'string' || !Array.isArray(details.legs)) continue;
      const row = document.createElement('button');
      row.type = 'button';
      const amount = format(Number(data.readBigUInt64LE(33)) / 1e9);
      row.textContent = details.name + ' · ' + amount + ' test SOL' + (data[32] === 1 ? ' · basket open' : data[32] === 2 ? ' · settled' : '');
      row.onclick = () => run(async () => {
        await load(pubkey.toBase58());
        $('vault').scrollIntoView({block:'nearest'});
      });
      directory.append(row);
    }
    if (!directory.childElementCount) directory.textContent = 'No public vaults yet.';
  } catch { directory.textContent = 'Could not load public vaults. Try refreshing.'; }
}
$('reload-directory').onclick = listVaults;
$('market-search').oninput = renderPicker;
$('market-results').textContent = 'Loading markets…';
fetch(api + '/v1/view/exchange/markets', {signal: AbortSignal.timeout(10000)})
  .then(response => { if (!response.ok) throw new Error(); return response.json(); })
  .then(list => { for (const market of list) markets.set(market.symbol, market); renderPicker(); })
  .catch(renderPicker);
void listVaults();
const invite = new URLSearchParams(location.search).get('vault');
if (invite) { $('load').elements.address.value = invite; run(() => load(invite)); }
updateMarkets();
rest();
stream();
setInterval(rest, 10000);
