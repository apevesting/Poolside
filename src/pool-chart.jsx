import { Button } from './components/ui/button.jsx';
import { NativeSelect } from './components/ui/native-select.jsx';
import { renderView } from './render-view.js';

const ranges = {
  '1H': {hours: 1, interval: '1m'},
  '24H': {hours: 24, interval: '15m'},
  '7D': {hours: 168, interval: '1h'},
};
const cache = new Map();
const choices = new Map();
const clean = bar => [bar.time, bar.open, bar.high, bar.low, bar.close].every(Number.isFinite)
  && bar.low > 0 && bar.low <= Math.min(bar.open, bar.close)
  && bar.high >= Math.max(bar.open, bar.close);
const timeLabel = time => new Date(time).toLocaleString([], {month:'short', day:'numeric', hour:'numeric', minute:'2-digit'});

export function createPoolChart(root, {api, usd, address, symbols, quote, events = []}) {
  const symbolOptions = [...new Set(symbols)];
  const choice = choices.get(address) ?? {};
  let symbol = symbolOptions.includes(choice.symbol) ? choice.symbol : symbolOptions[0];
  if (!symbol) return;
  let range = choice.range ?? '24H';
  let inspected = null;
  let lastPaint = '';
  renderView(root, <>
    <h3>Market price action</h3>
    <div className="chart-controls">
      <label>Market<NativeSelect defaultValue={symbol}>
        {symbolOptions.map(market => <option key={market}>{market}</option>)}
      </NativeSelect></label>
      <div className="chart-ranges" role="group" aria-label="Chart range">
        {Object.keys(ranges).map(label => <Button key={label} type="button">{label}</Button>)}
      </div>
    </div>
    <div className="chart-summary" /><div className="chart-plot" />
    <p className="chart-hint">Focus the chart and use the left and right arrow keys to inspect prices.</p>
    <ul className="chart-events" aria-label="Trade markers" /><p className="chart-bar" aria-live="polite" />
  </>);
  const select = root.querySelector('select');
  const buttons = root.querySelectorAll('.chart-ranges button');
  for (const button of buttons) button.onclick = () => {
    range = button.textContent;
    change();
  };
  select.onchange = () => { symbol = select.value; change(); };
  const summary = root.querySelector('.chart-summary');
  const plot = root.querySelector('.chart-plot');
  const legend = root.querySelector('.chart-events');
  const barLabel = root.querySelector('.chart-bar');
  const key = () => symbol + ':' + range;
  function change() {
    choices.set(address, {symbol, range});
    inspected = null;
    lastPaint = '';
    update();
  }
  function load() {
    const id = key();
    const existing = cache.get(id);
    if (existing?.pending || Date.now() - (existing?.requested ?? 0) < 30000) return;
    const state = {bars:existing?.bars, requested:Date.now(), pending:true};
    cache.set(id, state);
    const {hours, interval} = ranges[range];
    const now = Date.now();
    const params = new URLSearchParams({timeframe:interval, from:String(now - hours * 3600000), to:String(now)});
    fetch(api + '/v1/candles_v2/' + encodeURIComponent(symbol) + '?' + params, {signal:AbortSignal.timeout(8000)})
      .then(response => {
        if (!response.ok) throw new Error('Price history unavailable');
        return response.json();
      })
      .then(data => { state.bars = (data.bars ?? []).filter(clean).sort((a,b) => a.time - b.time); })
      .catch(() => { state.failed = true; })
      .finally(() => { state.pending = false; if (root.isConnected && key() === id) paint(); });
  }
  function paint() {
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.textContent === range));
    const state = cache.get(key());
    const bars = state?.bars ?? [];
    const latest = bars.at(-1);
    const live = quote(symbol);
    const current = live?.value ?? latest?.close;
    const change = latest && bars.length > 1 ? 100 * (latest.close / bars[0].open - 1) : null;
    summary.textContent = current ? usd(current) + (live ? ' · Phoenix ' + (live.source === 'mid' ? 'midpoint' : 'mark') : ' · Last candle close') : 'Quote unavailable';
    if (change !== null) summary.textContent += ' · ' + (change >= 0 ? '+' : '') + change.toFixed(2) + '% across displayed candles';
    const paintKey = key() + ':' + (state?.requested ?? 0) + ':' + (state?.pending ?? false);
    if (lastPaint === paintKey) return;
    lastPaint = paintKey;
    inspected = null;
    legend.replaceChildren();
    if (!bars.length) {
      renderView(plot, state?.failed ? 'Recent price action is unavailable. Retrying automatically.'
        : state?.pending ? 'Loading Phoenix candles…' : 'No trades in this range. Try a longer range.');
      barLabel.textContent = '';
      return;
    }
    const width = 560, height = 180, left = 8, chartWidth = 468, top = 10, chartHeight = 140;
    const interval = {'1H':60000, '24H':900000, '7D':3600000}[range];
    const visibleEvents = events.filter(event => event.symbol === symbol
      && event.time >= bars[0].time && event.time < latest.time + interval);
    const low = Math.min(...bars.map(b => b.low), ...visibleEvents.map(event => event.price));
    const high = Math.max(...bars.map(b => b.high), ...visibleEvents.map(event => event.price));
    const padding = Math.max((high - low) * .08, high * .0001);
    const lower = low - padding, upper = high + padding;
    const y = price => top + chartHeight * (upper - price) / (upper - lower);
    const step = chartWidth / bars.length;
    const x = i => left + (i + .5) * step;
    const grid = [0, .5, 1].map(ratio => {
      const tick = upper - ratio * (upper - lower);
      return <g key={ratio}>
        <line className="chart-grid" x1={left} y1={y(tick)} x2={left + chartWidth} y2={y(tick)} />
        <text x={left + chartWidth + 6} y={y(tick) + 4}>{usd(tick)}</text>
      </g>;
    });
    const candles = bars.map((bar, i) => {
      const center = x(i), body = Math.max(1, Math.min(10, step * .6));
      const color = bar.close >= bar.open ? 'up' : 'down';
      return <g className={color} key={bar.time}>
        <line x1={center} y1={y(bar.high)} x2={center} y2={y(bar.low)} />
        <rect x={center - body / 2} y={Math.min(y(bar.open), y(bar.close))}
          width={body} height={Math.max(1, Math.abs(y(bar.open) - y(bar.close)))} />
      </g>;
    });
    const markers = visibleEvents.map(event => {
      const index = bars.findLastIndex(bar => bar.time <= event.time);
      const item = document.createElement('li');
      item.style.setProperty('--market-color', event.color);
      item.textContent = event.label + ' · ' + usd(event.price) + ' · ' + timeLabel(event.time);
      legend.append(item);
      return <g className="chart-event" key={event.label}>
        <line x1={x(index)} x2={x(index)} y1={top} y2={top + chartHeight} />
        <circle cx={x(index)} cy={y(event.price)} r={5} fill={event.color}>
          <title>{event.label} · {usd(event.price)}</title>
        </circle>
      </g>;
    });
    renderView(plot, <svg viewBox={`0 0 ${width} ${height}`} role="img" tabIndex={0}>
      <g>{grid}{candles}{markers}</g>
      <text x={left} y={171}>{timeLabel(bars[0].time)}</text>
      <text x={left + chartWidth} y={171} textAnchor="end">{timeLabel(latest.time)}</text>
    </svg>);

    const svg = plot.firstElementChild;
    svg.setAttribute('aria-label', `${symbol} Phoenix price chart, ${range}. From ${timeLabel(bars[0].time)} to ${timeLabel(latest.time)}. Lowest ${usd(low)}, highest ${usd(high)}. Use left and right arrow keys to inspect candles.`);
    function describe(index) {
      if (inspected === index) return;
      inspected = index;
      const bar = bars[index];
      barLabel.textContent = timeLabel(bar.time) + ' · Open ' + usd(bar.open) + ' · High ' + usd(bar.high) + ' · Low ' + usd(bar.low) + ' · Close ' + usd(bar.close);
    }
    svg.onpointermove = event => {
      const bounds = svg.getBoundingClientRect();
      const position = (event.clientX - bounds.left) * width / bounds.width;
      describe(Math.max(0, Math.min(bars.length - 1, Math.floor((position - left) / step))));
    };
    svg.onpointerleave = () => describe(bars.length - 1);
    svg.onkeydown = event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const direction = event.key === 'ArrowLeft' ? -1 : 1;
      describe(Math.max(0, Math.min(bars.length - 1, (inspected ?? bars.length - 1) + direction)));
    };
    describe(bars.length - 1);
  }
  function update() {
    if (!root.isConnected) return;
    load();
    paint();
  }
  update();
  return update;
}
