import { Button } from './components/ui/button.jsx';
import { Input } from './components/ui/input.jsx';
import { Badge } from './components/ui/badge.jsx';
import { Card } from './components/ui/card.jsx';
import { NativeSelect } from './components/ui/native-select.jsx';

export function PoolsideApp() {
  return (
    <>
      <div className="network-banner">
        <strong>DEVNET DEMO</strong>
        <span>
          Uses Devnet SOL and simulated trades. No real funds are traded.
        </span>
      </div>
      <header>
        <a className="brand" href="./">
          <img src="/poolside.svg" alt="" width="28" height="28" />
          Poolside
        </a>
        <nav>
          <a
            className="faucet"
            href="https://faucet.solana.com/"
            target="_blank"
            rel="noopener noreferrer"
          >
            Devnet SOL faucet ↗
          </a>
          <Button id="open-guide" type="button" variant="outline">
            How it works
          </Button>
          <Button id="connect">Connect wallet</Button>
        </nav>
      </header>
      <main>
        <section className="hero">
          <div>
            <h1>Pool your funds. Pick your side.</h1>
            <p className="intro">
              Poolside lets friends pool funds and trade a shared portfolio of
              long and short positions on Solana.
            </p>
            <Button asChild>
              <a href="#vaults">Explore pools</a>
            </Button>
          </div>
          <Card className="board gap-0">
            <div className="board-title">
              <span>Phoenix markets</span>
              <small id="feed">Connecting</small>
            </div>
            <div id="quotes"></div>
          </Card>
        </section>
        <section id="vaults">
          <div className="directory">
            <div>
              <h2>Pools</h2>
              <p>
                Browse public pools, see what they’re trading, and join while
                deposits are open.
              </p>
            </div>
            <Button id="open-create" type="button">
              Create pool
            </Button>
          </div>
          <div id="featured-pool"></div>
          <div className="pool-filters">
            <label>
              Search pools
              <Input
                id="pool-search"
                type="search"
                placeholder="e.g. Weekend Trades or SOL"
              />
            </label>
            <label>
              Status
              <NativeSelect id="pool-filter">
                <option value="all">All statuses</option>
                <option value="funding">Accepting deposits</option>
                <option value="trading">Trading</option>
                <option value="settled">Settled</option>
              </NativeSelect>
            </label>
            <Button id="reload-directory" type="button">
              Refresh
            </Button>
          </div>
          <div id="directory" aria-live="polite"></div>
          <p id="pool-filter-empty" hidden>
            No pools match these filters.
          </p>
          <p id="status" role="status"></p>
          <div id="receipt"></div>
        </section>
      </main>
      <dialog
        data-slot="dialog"
        id="create-dialog"
        className="pool-dialog"
        aria-labelledby="create-title"
      >
        <header>
          <h2 id="create-title">Create a pool</h2>
          <form method="dialog">
            <Button aria-label="Close create pool">×</Button>
          </form>
        </header>
        <form id="create" noValidate>
          <ol className="create-progress" aria-label="Form progress">
            <li>Details</li>
            <li>Markets</li>
            <li>Allocation</li>
          </ol>
          <div id="create-body">
            <section data-create-step>
              <label>
                Pool name
                <Input
                  name="name"
                  maxLength="32"
                  placeholder="e.g. Weekend Trades"
                  required
                />
              </label>
              <div className="create-settings">
                <label>
                  Visibility
                  <NativeSelect name="visibility">
                    <option value="0">Public</option>
                    <option value="1">Private · invited wallets only</option>
                  </NativeSelect>
                </label>
                <label>
                  Withdrawal fee (%)
                  <Input
                    name="fee"
                    type="number"
                    min="0"
                    max="10"
                    step="0.01"
                    defaultValue="0"
                    placeholder="0.00"
                    required
                  />
                </label>
              </div>
            </section>
            <section data-create-step hidden>
              <label>
                Search Phoenix markets
                <Input
                  id="market-search"
                  type="search"
                  placeholder="e.g. SOL, Bitcoin, or equities"
                  autoComplete="off"
                />
              </label>
              <div id="market-results"></div>
              <ul id="picked-markets" aria-label="Selected markets"></ul>
            </section>
            <section
              data-create-step
              hidden
              aria-label="Basket allocation"
              tabIndex="-1"
            >
              <div id="allocation-editor"></div>
              <label className="preview-balance">
                Example pool size (Devnet SOL)
                <Input
                  id="preview-size"
                  type="number"
                  min="0"
                  step="any"
                  defaultValue="10"
                  placeholder="e.g. 10"
                />
              </label>
              <ul id="basket-list"></ul>
              <p id="rebalance-note" hidden>
                Saving locks new entry prices. Gains and losses carry forward.
              </p>
            </section>
          </div>
          <p id="create-status" role="status"></p>
          <div className="dialog-receipt" id="create-receipt"></div>
          <div className="create-actions">
            <Button id="create-back" variant="outline" type="button" hidden>
              Back
            </Button>
            <Button id="create-next" type="submit">
              Continue
            </Button>
          </div>
        </form>
      </dialog>
      <dialog
        data-slot="dialog"
        id="details-dialog"
        className="pool-dialog"
        aria-labelledby="vault-name"
      >
        <header>
          <div className="pool-header-title">
            <strong>Pool details</strong>
            <Button
              id="share"
              type="button"
              className="pool-icon-button"
              aria-label="Copy invite link"
              title="Copy invite link"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M10 13a5 5 0 0 0 7.1.5l3-3a5 5 0 0 0-7.1-7.1l-1.7 1.7" />
                <path d="M14 11a5 5 0 0 0-7.1-.5l-3 3a5 5 0 0 0 7.1 7.1l1.7-1.7" />
              </svg>
            </Button>
            <Button
              id="refresh"
              type="button"
              className="pool-icon-button"
              aria-label="Refresh pool"
              title="Refresh pool"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M20 7v5h-5" />
                <path d="M4 17v-5h5" />
                <path d="M5.6 9a7 7 0 0 1 11.6-2.3L20 12M4 12l2.8 5.3A7 7 0 0 0 18.4 15" />
              </svg>
            </Button>
          </div>
          <div className="pool-header-actions">
            <a
              id="address"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="View pool account on Solana Explorer (opens in a new tab)"
            >
              View transaction ↗
            </a>
            <form method="dialog">
              <Button aria-label="Close pool details">×</Button>
            </form>
          </div>
        </header>
        <div id="vault"></div>
        <p id="details-status" role="status"></p>
        <div className="dialog-receipt" id="details-receipt"></div>
      </dialog>
      <dialog
        data-slot="dialog"
        id="guide-dialog"
        className="pool-dialog"
        aria-labelledby="guide-title"
      >
        <header>
          <h2 id="guide-title">How Poolside works</h2>
          <form method="dialog">
            <Button aria-label="Close guide">×</Button>
          </form>
        </header>
        <div className="pool-guide">
          <p>
            Poolside uses Devnet SOL and simulates trades with live Phoenix
            prices. On Solana mainnet, pools will use USDC, and creators will
            manage them the same way.
          </p>
          <ol>
            <li>
              <strong>Join a pool.</strong> Connect a devnet wallet, choose a
              pool accepting deposits, and deposit Devnet SOL.
            </li>
            <li>
              <strong>Follow the basket.</strong> Check the market charts and
              paper return in pool details. While deposits are open, the return
              is a preview.
            </li>
            <li>
              <strong>Withdraw.</strong> You can take back your deposit while
              the pool is funding. Once trading starts, wait for the manager to
              settle, then claim your share.
            </li>
          </ol>
          <p>
            <strong>Managing a pool?</strong> Choose long or short markets, set
            allocations totaling 100%, and share the pool link. To make changes,
            connect the creator wallet and select <strong>Edit basket</strong>.
            Starting paper trading locks entry prices and closes deposits.
          </p>
          <p>
            <strong>Your deposit is yours to withdraw.</strong> Only your wallet
            can withdraw your share. The manager can settle the pool, and basket
            gains or losses affect what you receive.
          </p>
          <Button id="open-practice-pool" type="button">
            Open Deposit Here
          </Button>
        </div>
      </dialog>
      <dialog
        data-slot="dialog"
        id="wallet-dialog"
        aria-labelledby="wallet-title"
      >
        <h2 id="wallet-title">Connect a devnet wallet</h2>
        <div id="wallet-options"></div>
        <form method="dialog">
          <Button>Cancel</Button>
        </form>
      </dialog>
      <footer>
        <strong className="brand">
          <img src="/poolside.svg" alt="" width="28" height="28" />
          Poolside
        </strong>
        <span>Devnet SOL deposits. Paper trades at Phoenix prices.</span>
        <a
          className="social-link"
          href="https://x.com/PoolsidePerps"
          target="_blank"
          rel="noopener noreferrer"
        >
          Poolside on X ↗
        </a>
      </footer>
    </>
  );
}

export function PoolDetails({
  vault,
  stage,
  phase,
  depositStatus,
  canDeposit,
  canWithdraw,
  canFundReserve,
  owner,
  funding,
  inviteAllowed,
  redeemable,
}) {
  return (
    <>
      <div className="pool-detail-heading">
        <div>
          <small>{vault.private ? 'Private pool' : 'Public pool'}</small>
          <h2 id="vault-name" />
        </div>
        <div className="pool-head-metrics">
          <Badge className={`pool-stage ${stage.kind}`}>{stage.label}</Badge>
          <p id="pnl" className="pool-performance pool-head-return" />
        </div>
      </div>
      <ol className="round-timeline" aria-label="Round progress">
        {['Deposits', 'Trading', 'Settled', 'Withdrawals'].map(
          (label, index) => (
            <li
              key={label}
              aria-current={index === phase ? 'step' : undefined}
              className={index < phase ? 'complete' : undefined}
            >
              {label}
            </li>
          ),
        )}
      </ol>
      <section
        className="pool-overview"
        aria-label="Pool allocation and deposits"
      >
        <div id="vault-legs" />
        <div className="pool-balances">
          <div>
            <small>Pooled · Devnet SOL</small>
            <strong id="vault-total" />
          </div>
          <div>
            <small>Your deposit · Devnet SOL</small>
            <strong id="vault-share" />
          </div>
        </div>
      </section>
      {depositStatus && <p className="pool-notice">{depositStatus}</p>}
      <p id="terms" />
      {vault.entry && (
        <div className="pool-positions">
          <h3>Paper positions</h3>
          <p id="initial-balance" />
          <ul id="entry-log" />
        </div>
      )}
      {(canDeposit || canWithdraw || canFundReserve) && (
        <form id="fund">
          <label>
            Amount in Devnet SOL
            <Input
              name="amount"
              type="number"
              placeholder="e.g. 0.5"
              min="0.000000001"
              step="0.000000001"
              required
            />
          </label>
          <div className="actions">
            {canDeposit && (
              <Button type="submit" value="1">
                Deposit
              </Button>
            )}
            {canWithdraw && (
              <Button type="submit" value="2">
                Withdraw
              </Button>
            )}
            {canFundReserve && (
              <Button type="submit" value="7">
                Fund payouts
              </Button>
            )}
          </div>
        </form>
      )}
      {inviteAllowed && (
        <form id="invite-wallet">
          <label>
            Invite a wallet
            <Input name="wallet" placeholder="Solana wallet address" required />
          </label>
          <Button type="submit">Allow wallet</Button>
        </form>
      )}
      <details className="pool-scenario">
        <summary>What if a market moves?</summary>
        <div className="scenario-controls">
          <label>
            Market
            <NativeSelect id="scenario-market" />
          </label>
          <label>
            Price move <output id="scenario-move-value">0%</output>
            <Input
              id="scenario-move"
              type="range"
              min="-25"
              max="25"
              step="0.5"
              defaultValue="0"
            />
          </label>
        </div>
        <p className="scenario-result">
          Estimated basket impact{' '}
          <output id="scenario-impact" aria-live="polite" />
        </p>
        <p className="scenario-note">
          Assumes other prices stay flat. Before fees, funding, and liquidation.
        </p>
      </details>
      <section id="pool-chart" className="pool-chart" />
      {owner && !vault.settled && (
        <section className="manager-panel">
          <h3>Manage pool</h3>
          <p>
            {vault.open
              ? 'Edit the basket to rebalance, or settle to let depositors withdraw.'
              : 'Keep accepting deposits or start paper trading. Starting closes deposits.'}
          </p>
          <div className="actions">
            <Button id="edit-basket" variant="outline">
              Edit basket
            </Button>
            <Button id="position" disabled={funding && vault.total === 0n}>
              {vault.open ? 'Settle pool' : 'Start paper trading'}
            </Button>
          </div>
        </section>
      )}
      {redeemable && (
        <>
          <Button id="redeem">Withdraw settlement</Button>
          <p id="payout" />
        </>
      )}
      {owner && vault.total === 0n && vault.reserve > 0 && (
        <Button id="sweep">Withdraw reserve and fees</Button>
      )}
    </>
  );
}
