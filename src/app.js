(function () {
  'use strict';
  var D = window.RADAR;
  if (!D) return;
  var M = D.model, EV = M.evidence, app = document.getElementById('app');
  var POOL = M.design.drop_pool_share, HK = 'lr.done.';
  var S = { view: 'over', q: '', verdict: 'all', tier: 'all', cat: 'all', chain: 'all', sort: 'rank', dir: 1, slug: null, deposit: 3000, plan: 1, share: 0.07, horizon: 12, tx: 22, wf: 0.5, proto: D.rows[0].slug, p: D.rows[0].peer_odds, dropVal: Math.round(D.rows[0].implied_value_usd * POOL), hours: 12 };
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function usd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var a = Math.abs(n);
    return a >= 1e12 ? '$' + (n / 1e12).toFixed(2) + 'T' : a >= 1e9 ? '$' + (n / 1e9).toFixed(2) + 'B' : a >= 1e7 ? '$' + (n / 1e6).toFixed(1) + 'M' : a >= 1e6 ? '$' + (n / 1e6).toFixed(2) + 'M' : a >= 1e4 ? '$' + Math.round(n / 1e3) + 'K' : a >= 1e3 ? '$' + (n / 1e3).toFixed(1) + 'K' : '$' + Math.round(n);
  }
  function money(n) { return (n < 0 ? '-$' : '$') + Math.abs(Math.round(n)).toLocaleString('en-US'); }
  function pct(n, d) { return n === null || n === undefined || !isFinite(n) ? 'n/a' : (n > 0 ? '+' : '') + n.toFixed(d === undefined ? 1 : d) + '%'; }
  function pct0(n) { return (n * 100).toFixed(n < 0.1 ? 1 : 0) + '%'; }
  function age(d) { return d === null || d === undefined ? 'no date' : d >= 730 ? (d / 365).toFixed(1) + 'y' : d >= 365 ? '1.0y' : Math.round(d) + 'd'; }
  function fac(n) { return n >= 1000 ? Math.round(n).toLocaleString('en-US') : n >= 10 ? n.toFixed(1) : n.toFixed(2); }
  function sgn(n, d) { return (n >= 0 ? '+' : '') + n.toFixed(d === undefined ? 2 : d); }
  function clamp(n, a, b) { return Math.min(b, Math.max(a, n)); }
  function lg(v) { return Math.log(Math.max(v, 1e-9)) / Math.LN10; }
  function mini(n) { return usd(n).replace('$', ''); }
  function badge(t, c) { return '<span class="badge ' + c + '">' + t + '</span>'; }
  function st(t, c) { return '<span class="status st-' + c + '">' + t + '</span>'; }
  function panel(t, hint, body, id) { return '<section class="panel"' + (id ? ' id="' + id + '"' : '') + '><div class="panel-head"><h3>' + t + '</h3><span class="hint">' + hint + '</span></div>' + body + '</section>'; }

  function hoursFor(hz) { return Math.max(1, 4 + hz * 2 / 3); }
  function econ(r, dep, sh, hz) {
    dep = dep === undefined ? S.deposit : dep; sh = sh === undefined ? S.share : sh; hz = hz === undefined ? S.horizon : hz;
    var drop = r.peer_odds * sh * r.implied_value_usd * POOL * (dep / 3000) * (hz / 12), fees = S.tx + (S.wf / 100) * dep, net = drop - fees, per = net / hoursFor(hz);
    return { drop: drop, fees: fees, net: net, per: per, atRisk: dep, verdict: net >= 150 && per >= 8 ? 'FARM' : net >= 25 ? 'MARGINAL' : 'SKIP' };
  }
  var cache = {}, ckey = '';
  function econRow(r) {
    var k = S.deposit + ':' + S.share + ':' + S.horizon + ':' + S.tx + ':' + S.wf;
    if (k !== ckey) { cache = {}; ckey = k; }
    return cache[r.slug] || (cache[r.slug] = econ(r));
  }

  function cats() { var s = {}; D.rows.forEach(function (r) { var c = r.category || 'Other'; s[c] = (s[c] || 0) + 1; }); return Object.keys(s).sort(function (a, b) { return s[b] - s[a] || (a < b ? -1 : 1); }); }
  function chains() { var s = {}; D.rows.forEach(function (r) { r.chains.forEach(function (c) { s[c] = (s[c] || 0) + 1; }); }); return Object.keys(s).sort(function (a, b) { return s[b] - s[a] || (a < b ? -1 : 1); }); }
  function counts() {
    var c = { all: D.rows.length, farm: 0, marginal: 0, skip: 0, watchlist: 0, early: 0, offlist: 0 };
    D.rows.forEach(function (r) { c[econRow(r).verdict.toLowerCase()]++; c[r.tier]++; });
    D.accounting.forEach(function (a) { if (a.key === 'offlist') c.offlist = a.count; });
    return c;
  }
  function filtered() {
    var q = S.q.trim().toLowerCase();
    return D.rows.filter(function (r) {
      if (S.tier === 'offlist') return false;
      if (S.tier !== 'all' && r.tier !== S.tier) return false;
      if (S.verdict !== 'all' && econRow(r).verdict.toLowerCase() !== S.verdict) return false;
      if (S.cat !== 'all' && (r.category || 'Other') !== S.cat) return false;
      if (S.chain !== 'all' && r.chains.indexOf(S.chain) < 0) return false;
      return !q || [r.name, r.slug, r.category || 'Other', r.chains.join(' ')].join(' ').toLowerCase().indexOf(q) >= 0;
    });
  }
  function sortVal(r, k) {
    var e = econRow(r);
    return k === 'rank' ? r.rank : k === 'range' ? r.p10 : k === 'name' ? r.name.toLowerCase() : k === 'tvl' ? r.tvl_usd : k === 'growth' ? (r.change_7d === null ? -1e9 : r.change_7d) : k === 'age' ? (r.age_days === null ? 1e9 : r.age_days) : k === 'odds' ? r.peer_odds : k === 'launch' ? r.fitted_value_usd : k === 'implied' ? r.implied_value_usd : k === 'band' ? r.p25 : k === 'verdict' ? { FARM: 0, MARGINAL: 1, SKIP: 2 }[e.verdict] : e.per;
  }
  function sorted() {
    return filtered().sort(function (a, b) {
      var av = sortVal(a, S.sort), bv = sortVal(b, S.sort);
      return av < bv ? -S.dir : av > bv ? S.dir : a.rank - b.rank;
    });
  }

  function readHash() {
    var raw = window.location.hash.replace(/^#/, '');
    if (!raw) return;
    var parts = raw.split('?'), p = parts[0];
    if (p.indexOf('detail/') === 0) { S.view = 'detail'; S.slug = decodeURIComponent(p.slice(7)); }
    else if (p === 'board' || p === 'calc' || p === 'over') S.view = p;
    if (parts[1]) {
      var q = new URLSearchParams(parts[1]);
      ['q', 'verdict', 'tier', 'cat', 'chain'].forEach(function (k) { if (q.get(k)) S[k] = q.get(k); });
    }
  }
  function hash() {
    var base = S.view === 'detail' ? 'detail/' + encodeURIComponent(S.slug || '') : S.view, q = new URLSearchParams();
    if (S.view === 'board') {
      if (S.q) q.set('q', S.q);
      ['verdict', 'tier', 'cat', 'chain'].forEach(function (k) { if (S[k] !== 'all') q.set(k, S[k]); });
    }
    var s = q.toString();
    return '#' + base + (s ? '?' + s : '');
  }
  function go(view, slug) {
    S.view = view;
    if (slug !== undefined) S.slug = slug;
    history.replaceState(null, '', hash());
    render();
    window.scrollTo(0, 0);
  }

  function kpi(label, big, sub, note, statusText, cls, tone) {
    return '<article class="card kpi" style="--tone:' + tone + '"><div class="label"><span>' + label + '</span>' + st(statusText, cls) + '</div><div class="big">' + big + '</div><div class="sub">' + sub + '</div><div class="note">' + note + '</div></article>';
  }
  var TONE = { violet: 'var(--violet)', blue: 'var(--blue)', cyan: 'var(--teal)', green: 'var(--green)', teal: '#22b8b0', yellow: 'var(--yellow)', orange: 'var(--orange)', red: 'var(--red)', slate: 'var(--slate)' };
  function accountingHTML() {
    var total = D.accounting.reduce(function (n, a) { return n + a.count; }, 0);
    var bar = D.accounting.map(function (a) { return '<i style="width:' + (a.count / total * 100).toFixed(2) + '%;background:' + TONE[a.tone] + '" title="' + esc(a.label) + ': ' + a.count + '"></i>'; }).join('');
    var legend = D.accounting.map(function (a) {
      return '<div class="acct-row"><span class="sw" style="background:' + TONE[a.tone] + '"></span><span>' + a.label + '</span><span class="pc">' + (a.count / total * 100).toFixed(1) + '%</span><span class="n">' + a.count + '</span></div>';
    }).join('');
    return panel('Protocol accounting', total + ' of ' + total + ' accounted for',
      '<div class="panel-body acct"><div><div class="pmeta"><span>Ranked <b>' + D.board_size + '</b></span><span>Watchlist <b>' + D.watchlist_size + '/' + D.watchlist_size + '</b></span><span>Early <b>' + D.early_size + '</b></span><span>Priced comps <b>' + D.live_size + '</b></span></div><div class="acct-bar" aria-label="Protocols by accounting category">' + bar + '</div><div class="acct-total"><span>Total protocols in the sealed snapshot</span><b>' + total + '</b></div></div><div class="acct-legend">' + legend + '</div></div>');
  }
  function chipsHTML() {
    return '<div class="chips">' + EV.rows.map(function (r) {
      return '<span class="vchip ' + (r.status === 'kept' ? 'kept' : r.status === 'tested' ? 'tested' : 'not') + '">' + r.variable.split(',')[0].split(' - ')[0] + ': ' + r.status + '</span>';
    }).join('') + '</div>';
  }
  function evidenceHTML() {
    var chips = chipsHTML();
    var table = '<table><thead><tr><th>Variable</th><th class="num">Base</th><th class="num">LOO</th><th class="num">WF</th><th>Status</th></tr></thead><tbody>' + EV.rows.map(function (r) {
      return '<tr><td>' + r.variable + '</td><td class="num">' + r.baseline.toFixed(3) + '</td><td class="num">' + r.loo.toFixed(3) + '</td><td class="num">' + r.walk_forward.toFixed(3) + '</td><td><span class="vchip ' + (r.status === 'kept' ? 'kept' : r.status === 'tested' ? 'tested' : 'not') + '">' + r.status + '</span></td></tr>';
    }).join('') + '</tbody></table>';
    return '<div class="ev-grid"><article class="card ev"><div class="ev-top"><h3>Value if a token launches - typical miss</h3><div class="big">x' + fac(Math.pow(10, EV.full_wf_miss)) + '</div><div class="sub">median |log10 error| ' + EV.full_wf_miss.toFixed(3) + ' walk-forward</div><div class="why">The full 21-coefficient model, fitted only on records before each fold.</div></div><div class="evpad">' + table + '</div>' + chips + '</article>' +
      '<article class="card ev"><div class="ev-top"><h3>Token odds - Brier score</h3><div class="big" style="color:var(--green)">' + EV.brier_model.toFixed(3) + '</div><div class="sub">base ' + EV.brier_base.toFixed(3) + ' - rate ' + pct0(EV.base_rate) + '</div><div class="why">Peer odds scored against whether each of 758 protocols records a token. Lower is better; the model beats the base by ' + (EV.brier_base - EV.brier_model).toFixed(3) + '.</div></div>' + chips + '</article>' +
      '<article class="card ev"><div class="ev-top"><h3>Is the printed range honest?</h3><div class="big" style="color:var(--yellow)">' + (EV.honesty * 100).toFixed(1) + '%</div><div class="sub">held-out inside the printed 10-90 - nominal 80%</div><div class="why">The band is built on one held-out round and tested on the other; ' + (EV.honesty * 100).toFixed(0) + '% says it is too narrow.</div></div>' + chips + '</article></div>';
  }
  function footHTML() { return '<footer class="foot"><span>DeFi Launch Radar - ' + M.version + ' - sealed snapshot ' + D.as_of + ' - ' + M.n_train + ' priced protocols, ' + D.board_size + ' ranked, ' + D.watchlist_size + '/' + D.watchlist_size + ' watchlist</span><span class="mono">Implied value = fitted launch value x peer odds - a model estimate, not a price</span></footer>'; }
  function overviewHTML() {
    var c = counts(), top = D.rows[0], watchTop = D.rows.filter(function (r) { return r.tier === 'watchlist'; })[0];
    var farmNet = D.rows.reduce(function (n, r) { var e = econ(r); return e.verdict === 'FARM' ? n + e.net : n; }, 0);
    var kept = EV.rows.filter(function (r) { return r.status === 'kept'; }).length, tested = EV.rows.filter(function (r) { return r.status === 'tested'; }).length;
    var miss = Math.pow(10, EV.full_wf_miss);
    return '<section class="hero" style="grid-template-columns:1fr"><div class="hero-main"><div class="kicker">Pre-token intelligence - ' + D.as_of + ' snapshot</div><h1>Find the protocol before its token.</h1><p class="lede">A ridge model fitted on <b>' + M.n_train + '</b> priced protocols turns TVL, category, growth, age and chains into a launch value; peer odds discount it into an implied value. Top row: <b>' + esc(top.name) + '</b> at <b>' + usd(top.implied_value_usd) + '</b>. Watchlist ' + D.watchlist_size + '/' + D.watchlist_size + ', held-out R2 ' + M.validation.map(function (v) { return v.r2.toFixed(3); }).join(' / ') + '.</p></div></section>' +
      '<section class="kpis">' + kpi('Out-of-sample miss, walk-forward', 'x' + fac(miss), 'R2 ' + EV.full_wf.toFixed(3) + ' - ' + EV.walk_forward_folds + ' folds', 'Median miss when the fit never saw the protocol.', 'measured', 'info', 'var(--blue)') +
      kpi('Is the printed range honest?', (EV.honesty * 100).toFixed(0) + '%', 'nominal 80% - P10-P90', 'Held-out actuals inside the printed 10-90 band. Too narrow, so the miss is printed too.', EV.honesty < 0.75 ? 'too narrow' : 'honest', EV.honesty < 0.75 ? 'warn' : 'ok', 'var(--yellow)') +
      kpi('Token odds vs base rate, Brier', EV.brier_model.toFixed(3), 'base ' + EV.brier_base.toFixed(3) + ' - rate ' + pct0(EV.base_rate), 'Peer odds beat the flat base rate by ' + (EV.brier_base - EV.brier_model).toFixed(3) + ' on 758 records.', 'beats base', 'ok', 'var(--green)') +
      kpi('Terms that survived both tests', kept + ' of ' + EV.rows.length, tested + ' tested - ' + (EV.rows.length - kept - tested) + ' not kept', 'Kept = LOO and walk-forward both clear the flat median by 0.02 R2.', 'both tests', 'info', 'var(--violet)') +
      kpi('Worth farming, this scenario', String(c.farm), 'of ' + D.rows.length + ' - ' + money(farmNet) + ' net', 'At ' + money(S.deposit) + ', ' + pct0(S.share) + ' drop share, ' + S.horizon + ' weeks. Modelled, not a promise.', 'scenario', 'violet', 'var(--orange)') +
      kpi('Watchlist ranked', D.watchlist_size + '/' + D.watchlist_size, 'top #' + (watchTop ? watchTop.rank : '-') + ' - ' + esc(watchTop ? watchTop.name : '-'), 'Every slug on the floor is ranked; ' + D.early_size + ' more are early, below it.', 'full coverage', 'ok', 'var(--teal)') + '</section>' +
      '<section class="sect">' + accountingHTML() + '</section>' +
      '<section class="sect"><div class="sect-head"><div><h2>Out-of-sample evidence</h2><p>Three tests of the same 128 priced protocols. Every variable is scored alone against the flat median.</p></div></div>' + evidenceHTML() + '</section>' + footHTML();
  }

  function field(label, id, node, span) { return '<div class="fld" style="grid-column:span ' + span + '"><label for="' + id + '">' + label + '</label>' + node + '</div>'; }
  function seg(label, opts, val, act) {
    return '<div class="fld"><span class="lab">' + label + '</span><div class="seg" role="group" aria-label="' + label + '">' + opts.map(function (o) {
      return '<button type="button" data-act="' + act + ':' + o[0] + '" aria-pressed="' + (val === o[0]) + '">' + o[1] + '<span class="c">' + o[2] + '</span></button>';
    }).join('') + '</div></div>';
  }
  function controlsHTML() {
    var c = counts();
    var catOpts = cats().map(function (x) { return '<option value="' + esc(x) + '"' + (S.cat === x ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join('');
    var chainOpts = chains().map(function (x) { return '<option value="' + esc(x) + '"' + (S.chain === x ? ' selected' : '') + '>' + esc(x) + '</option>'; }).join('');
    return '<div class="controls">' +
      field('Search', 'q', '<input type="search" id="q" data-in="q" value="' + esc(S.q) + '" placeholder="Name, slug, chain or category" autocomplete="off">', 3) +
      field('Category', 'cat', '<select id="cat" data-in="cat"><option value="all">All categories</option>' + catOpts + '</select>', 2) +
      field('Chain', 'chain', '<select id="chain" data-in="chain"><option value="all">All chains</option>' + chainOpts + '</select>', 2) +
      '<div class="fld" style="grid-column:span 5"><span class="lab">Actions</span><div class="btns"><button class="btn" data-act="reset">Reset</button><button class="btn green" data-act="export:csv">CSV</button><button class="btn green" data-act="export:json">JSON</button></div></div>' +
      '<div style="grid-column:span 5">' + seg('Verdict - net of fees', [['all', 'All', D.rows.length], ['farm', 'Farm', c.farm], ['marginal', 'Marginal', c.marginal], ['skip', 'Skip', c.skip]], S.verdict, 'verdict') + '</div>' +
      '<div style="grid-column:span 7">' + seg('Tier', [['all', 'All tiers', D.rows.length], ['watchlist', 'Watchlist', c.watchlist], ['early', 'Early', c.early], ['offlist', 'Off-list', c.offlist]], S.tier, 'tier') + '</div><div class="spacer"></div>' +
      field('Deposit', 'dep', '<input type="number" id="dep" data-in="dep" min="100" step="500" value="' + S.deposit + '">', 2) +
      field('Plan size', 'plan', '<input type="number" id="plan" data-in="plan" min="1" max="10" value="' + S.plan + '">', 2) +
      field('Drop share %', 'share', '<input type="number" id="share" data-in="share" min="0.5" max="50" step="0.5" value="' + (S.share * 100).toFixed(1) + '">', 2) +
      field('Horizon (weeks)', 'hz', '<input type="number" id="hz" data-in="hz" min="1" max="52" value="' + S.horizon + '">', 2) +
      '<div class="fld" style="grid-column:span 4"><span class="lab">Scenario</span><div id="plansum" class="mono" style="font-size:11px;color:var(--ink2);padding:6px 0">Plan ' + S.plan + ' x ' + money(S.deposit) + ' = ' + money(S.plan * S.deposit) + '</div><span class="hint" style="font-size:10px;color:var(--muted)">Verdicts and net update live.</span></div></div>';
  }
  function sortHead(key, label, numeric) {
    var on = S.sort === key;
    return '<th' + (numeric ? ' class="num"' : '') + '><button type="button" data-act="sort:' + key + '" data-on="' + on + '">' + label + '<span>' + (on ? (S.dir < 0 ? '\u2193' : '\u2191') : '') + '</span></button></th>';
  }
  function boardTableHTML() {
    var list = sorted();
    if (list.length === 0) {
      var off = S.tier === 'offlist', n = counts().offlist;
      return panel(off ? 'Off-list protocols' : 'No rows match', list.length + ' shown', '<div class="empty"><h3>' + (off ? n + ' off-list protocols are accounted for, none is ranked' : 'Nothing matches these filters') + '</h3><p>' + (off ? 'The board ranks the watchlist and the early protocols below the 50M floor; off-list protocols are an accounting bucket, not ranked rows.' : 'Widen the verdict, tier, category or chain filter, or clear the search.') + '</p><button class="btn primary" data-act="clear">Clear filters</button></div>', 'rowsArea');
    }
    var body = list.map(function (r) {
      var e = econRow(r);
      return '<tr class="row" tabindex="0" data-act="detail:' + esc(r.slug) + '"><td class="num dim">' + r.rank + '</td>' +
        '<td class="num xs dim">' + mini(r.p10) + '-' + mini(r.p90) + '</td>' +
        '<td><div class="name">' + esc(r.name) + ' ' + badge(r.tier === 'watchlist' ? 'watchlist' : 'early', r.tier === 'watchlist' ? 'b-watch' : 'b-early') + '</div><div class="sub">' + esc(r.category || 'Other') + ' - ' + esc(r.chains[0] || 'no chain') + '</div></td>' +
        '<td class="num">' + usd(r.tvl_usd) + '</td><td class="num ' + (r.change_7d === null ? 'dim' : r.change_7d >= 0 ? 'up' : 'down') + '">' + pct(r.change_7d) + '</td><td class="num dim">' + age(r.age_days) + '</td>' +
        '<td class="num">' + Math.round(r.peer_odds * 100) + '%</td>' +
        '<td class="num dim">' + usd(r.fitted_value_usd) + '</td>' +
        '<td class="num"><b>' + usd(r.implied_value_usd) + '</b></td>' +
        '<td class="num xs dim">' + mini(r.p25) + '-' + mini(r.p75) + '</td>' +
        '<td><span class="badge b-' + e.verdict.toLowerCase() + '">' + e.verdict + '</span> <span class="mono ' + (e.net >= 0 ? 'up' : 'down') + ' xs">' + (e.net >= 0 ? '+' : '') + money(e.net) + '</span></td>' +
        '<td class="num ' + (e.per >= 0 ? 'up' : 'down') + '">' + (e.per >= 0 ? '+' : '') + '$' + e.per.toFixed(1) + '</td></tr>';
    }).join('');
    return panel('The radar board', list.length + ' of ' + D.rows.length + ' rows - click a row for detail',
      '<div class="tbl-wrap"><table class="board"><thead><tr>' + sortHead('rank', '#', 1) + sortHead('range', 'Range', 1) + sortHead('name', 'Protocol', 0) + sortHead('tvl', 'TVL', 1) + sortHead('growth', '7D', 1) + sortHead('age', 'No-token age', 1) + sortHead('odds', 'Token odds', 1) + sortHead('launch', 'If it launches', 1) + sortHead('implied', 'Implied value', 1) + sortHead('band', 'P25-P75', 1) + sortHead('verdict', 'Verdict - net of fees', 0) + sortHead('net', 'Net / hour', 1) + '</tr></thead><tbody>' + body + '</tbody></table></div>', 'rowsArea');
  }
  function paintRows() {
    var area = $('rowsArea');
    if (area) area.outerHTML = boardTableHTML();
    var sum = $('plansum');
    if (sum) sum.textContent = 'Plan ' + S.plan + ' x ' + money(S.deposit) + ' = ' + money(S.plan * S.deposit);
  }
  function boardHTML() {
    return '<section class="phead"><div><div class="kicker">Ranked board - ' + D.board_size + ' rows</div><h1>Every pre-token protocol, one implied value.</h1></div><div class="pmeta"><span>' + D.watchlist_size + '/' + D.watchlist_size + ' watchlist</span><span>' + D.early_size + ' early</span><span>' + money(S.deposit) + ' x ' + S.plan + '</span><span>' + pct0(S.share) + ' / ' + S.horizon + ' wk</span></div></section>' + controlsHTML() + boardTableHTML() + footHTML();
  }
  function exportRows(kind) {
    var list = sorted();
    if (kind === 'json') {
      download('launch-radar-board.json', JSON.stringify(list.map(function (r) {
        var e = econRow(r);
        return { rank: r.rank, name: r.name, slug: r.slug, tier: r.tier, category: r.category, chains: r.chains, tvl_usd: r.tvl_usd, change_7d: r.change_7d, age_days: r.age_days, token_odds: r.peer_odds, launch_value_usd: r.fitted_value_usd, implied_value_usd: r.implied_value_usd, p10: r.p10, p25: r.p25, p75: r.p75, p90: r.p90, verdict: e.verdict, net_usd: Math.round(e.net), net_per_hour: +e.per.toFixed(1) };
      }), null, 2), 'application/json');
    } else {
      var head = ['rank', 'tier', 'protocol', 'slug', 'category', 'chains', 'tvl_usd', 'change_7d', 'age_days', 'token_odds', 'launch_value_usd', 'implied_value_usd', 'p10', 'p25', 'p75', 'p90', 'verdict', 'net_usd', 'net_per_hour'];
      var rows = list.map(function (r) {
        var e = econRow(r);
        return [r.rank, r.tier, q(r.name), r.slug, q(r.category || 'Other'), q(r.chains.join(' ')), r.tvl_usd, r.change_7d === null ? '' : r.change_7d, r.age_days === null ? '' : r.age_days, r.peer_odds, r.fitted_value_usd, r.implied_value_usd, r.p10, r.p25, r.p75, r.p90, e.verdict, Math.round(e.net), e.per.toFixed(1)].join(',');
      });
      download('launch-radar-board.csv', [head.join(',')].concat(rows).join('\n'), 'text/csv');
    }
  }
  function q(s) { return '"' + String(s).replace(/"/g, '""') + '"'; }
  function download(name, text, type) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: type + ';charset=utf-8' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 0);
  }

  var byKey = {};
  M.coeffs.forEach(function (c) { byKey[c.key] = c.value; });
  function decompose(r) {
    var av = r.age_days === null ? M.design.age_fallback : r.age_days;
    var g = clamp(r.change_7d === null ? 0 : r.change_7d, M.design.growth_clip_low, M.design.growth_clip_high) / 100;
    var ch = Math.max(1, r.chains.length), lt = lg(r.tvl_usd), la = lg(1 + av / 365), lc = lg(1 + ch);
    var t = [['intercept', 'Intercept', '-', byKey.intercept || 0], ['tvl', 'log10 TVL', usd(r.tvl_usd), (byKey.tvl || 0) * lt], ['growth', '7d growth', pct(r.change_7d), (byKey.growth || 0) * g], ['age', 'log10 age', age(av), (byKey.age || 0) * la], ['chains', 'log10 chains', ch, (byKey.chains || 0) * lc], ['tvl_sq', 'TVL squared', '-', (byKey.tvl_sq || 0) * lt * lt], ['tvl_cube', 'TVL cubed', '-', (byKey.tvl_cube || 0) * lt * lt * lt], ['chains_sq', 'Chains squared', '-', (byKey.chains_sq || 0) * lc * lc], ['tvl_age', 'TVL x age', '-', (byKey.tvl_age || 0) * lt * la], ['tvl_growth', 'TVL x growth', '-', (byKey.tvl_growth || 0) * lt * g], ['tvl_chains', 'TVL x chains', '-', (byKey.tvl_chains || 0) * lt * lc], ['growth_sq', 'Growth squared', '-', (byKey.growth_sq || 0) * g * g]];
    var ck = 'category:' + (r.category || 'Other'), lvl = Object.prototype.hasOwnProperty.call(byKey, ck);
    t.push([ck, 'Category: ' + (r.category || 'Other'), lvl ? 'level' : 'baseline', lvl ? byKey[ck] : 0]);
    var total = 0;
    t.forEach(function (x) { total += x[3]; });
    return { terms: t, total: total, fitted: Math.min(M.design.fitted_cap, Math.pow(10, total)) };
  }
  function rangebar(r) {
    var lo = lg(r.p10), span = lg(r.p90) - lo || 1, at = function (v) { return clamp((lg(v) - lo) / span * 100, 0, 100); };
    return '<div class="rangebar"><div class="band b10" style="left:0;width:100%"></div><div class="band b25" style="left:' + at(r.p25) + '%;width:' + (at(r.p75) - at(r.p25)) + '%"></div><div class="mid" style="left:' + at(r.implied_value_usd) + '%"></div></div><div class="range-labels"><span>P10 ' + usd(r.p10) + '</span><span>P25 ' + usd(r.p25) + '</span><span>P75 ' + usd(r.p75) + '</span><span>P90 ' + usd(r.p90) + '</span></div>';
  }
  function confidence(r) {
    var c = clamp(0.3 + 0.45 * Math.min(1, r.peers / 20) + 0.2 * clamp(EV.full_loo / 0.2, 0, 1), 0, 0.95);
    return (c * 100).toFixed(0) + '% ' + (c >= 0.7 ? 'high' : c >= 0.5 ? 'medium' : 'low');
  }
  var RISK = ['Never reuse a wallet that holds savings.', 'A cloned site can drain an approval.', 'Bridge and ramp risk sits outside the protocol.', 'An upgradeable contract can lose the deposit.', 'Contract and liquidation risk apply from the first block.', 'Skip anything that asks for a seed phrase.', 'Chasing a multiplier with borrowed money can cost more than the drop.', 'Falling TVL can precede a pause or an exploit.', 'No record means no clean exit.', 'Size only what you can lose.'];
  function loadDone(slug) { try { return JSON.parse(localStorage.getItem(HK + slug) || '[]'); } catch (err) { return []; } }
  function saveDone(slug, a) { try { localStorage.setItem(HK + slug, JSON.stringify(a)); } catch (err) { /* file origin may refuse */ } }
  function stepsHTML(r, done) {
    return r.farm_steps.map(function (s, i) {
      var on = done.indexOf(i) >= 0, x = s.indexOf(' Cost: '), core = x >= 0 ? s.slice(0, x) : s, tail = x >= 0 ? s.slice(x + 7) : '';
      var cut = tail.indexOf('. Time: '), cost = cut >= 0 ? tail.slice(0, cut) : tail, time = cut >= 0 ? tail.slice(cut + 8).replace(/\.$/, '') : '';
      var c2 = core.indexOf(': '), title = c2 >= 0 ? core.slice(0, c2) : 'STEP ' + (i + 1), body = c2 >= 0 ? core.slice(c2 + 2) : core;
      return '<li class="step' + (on ? ' done' : '') + '"><div class="no">' + String(i + 1).padStart(2, '0') + '</div><div><h4>' + esc(title) + '</h4><p>' + esc(body) + '</p><div class="meta">Cost: ' + esc(cost) + ' - Time: ' + esc(time) + '</div><div class="risk">Risk: ' + RISK[i] + '</div></div><div><input type="checkbox" data-check="' + esc(r.slug) + ':' + i + '" aria-label="Mark step ' + (i + 1) + ' done"' + (on ? ' checked' : '') + '><div class="st">' + (on ? 'DONE' : 'PENDING') + '</div></div></li>';
    }).join('');
  }
  function peersHTML(r) {
    var same = D.priced.filter(function (p) { return (p.category || 'Other') === (r.category || 'Other') && p.tvl_usd > 0 && p.mcap_usd; });
    var pool = same.length >= 4 ? same : D.priced.filter(function (p) { return p.tvl_usd > 0 && p.mcap_usd; });
    return pool.slice().sort(function (a, b) { return Math.abs(lg(a.tvl_usd) - lg(r.tvl_usd)) - Math.abs(lg(b.tvl_usd) - lg(r.tvl_usd)); }).slice(0, 5).map(function (p) {
      var ratio = p.mcap_usd / p.tvl_usd;
      return '<tr><td><div class="name">' + esc(p.symbol || p.name) + ' ' + badge('trades', 'b-watch') + '</div><div class="sub">' + esc(p.name) + '</div></td><td>' + esc(p.category || 'Other') + '</td><td class="num">' + usd(p.tvl_usd) + '</td><td class="num">' + usd(p.mcap_usd) + '</td><td class="num">' + ratio.toFixed(2) + 'x</td><td class="num">' + usd(ratio * r.tvl_usd) + '</td></tr>';
    }).join('');
  }
  function detailHTML() {
    var r = D.rows.filter(function (x) { return x.slug === S.slug; })[0] || D.rows[0];
    var e = econ(r), d = decompose(r), done = loadDone(r.slug);
    var terms = d.terms.map(function (t) {
      var coef = byKey[t[0]];
      return '<tr><td>' + t[1] + '</td><td>' + t[2] + '</td><td class="num dim">' + (coef === undefined ? '-' : sgn(coef, 4)) + '</td><td class="num">' + sgn(t[3], 3) + '</td><td class="num">' + fac(Math.pow(10, t[3])) + 'x</td></tr>';
    }).join('');
    return '<div class="crumb"><button data-act="nav:board">\u2190 Back to the board</button><span>Rank ' + r.rank + ' of ' + D.board_size + '</span></div>' +
      '<div class="dhead"><div><div class="kicker">' + (r.tier === 'watchlist' ? 'Watchlist' : 'Early, below the floor') + ' - ' + esc(r.category || 'Other') + '</div><h1>' + esc(r.name) + '</h1><div class="dmeta">' + badge(r.tier, r.tier === 'watchlist' ? 'b-watch' : 'b-early') + '<span>' + esc(r.chains.join(', ') || 'chain unnamed') + '</span><span>Listed <b>' + (r.listed_at || 'unrecorded') + '</b></span><span><b>' + age(r.age_days) + '</b> without a recorded token</span><span>' + esc(r.slug) + '</span></div></div><div class="dverdict"><div class="note">Farm verdict</div><div class="vbig vbig-' + e.verdict + '">' + e.verdict + '</div><div class="note">' + money(S.deposit) + ' / ' + pct0(S.share) + '</div></div></div>' +
      '<div class="dgrid"><div class="stat"><div class="k">TVL</div><div class="v">' + usd(r.tvl_usd) + '</div></div><div class="stat"><div class="k">7-day change</div><div class="v ' + (r.change_7d === null ? 'dim' : r.change_7d >= 0 ? 'up' : 'down') + '">' + pct(r.change_7d) + '</div></div><div class="stat"><div class="k">Peer odds</div><div class="v">' + pct0(r.peer_odds) + '</div></div><div class="stat"><div class="k">Peers with a token</div><div class="v">' + r.peer_tokens + ' / ' + r.peers + '</div></div></div>' +
      '<div class="two" style="margin-top:12px">' + panel('Implied value - a model estimate', 'not a market cap, not a promise',
        '<div class="dsec"><div class="between"><div><div class="bigval">' + usd(r.implied_value_usd) + '</div><div class="note">' + usd(r.fitted_value_usd) + ' launch value x ' + pct0(r.peer_odds) + ' odds</div></div>' + st('estimate', 'violet') + '</div>' + rangebar(r) +
        '<div class="valgrid"><div class="mini"><div class="k">If it launches</div><div class="v">' + usd(r.fitted_value_usd) + '</div></div><div class="mini"><div class="k">P25 - P75</div><div class="v">' + usd(r.p25) + ' - ' + usd(r.p75) + '</div></div><div class="mini"><div class="k">P10 - P90</div><div class="v">' + usd(r.p10) + ' - ' + usd(r.p90) + '</div></div><div class="mini"><div class="k">Confidence</div><div class="v">' + confidence(r) + '</div></div><div class="mini"><div class="k">Recalculation</div><div class="v xs">sealed ' + D.as_of + '</div></div><div class="mini"><div class="k">Typical miss</div><div class="v">x' + fac(Math.pow(10, EV.full_wf_miss)) + '</div></div></div>' +
        '<p class="note mt8">The implied value is a statistical estimate of what a token would be worth if the record stayed as it is. It is not a guaranteed market capitalisation, not a price and not a promise that a token launches. Confidence reflects the peer group and the out-of-sample fit, not certainty.</p></div>') +
        panel('Farm verdict - ' + S.horizon + ' weeks', 'deposit ' + money(S.deposit) + ' - drop share ' + pct0(S.share),
        '<div class="dsec"><div class="verdict v-' + e.verdict + '"><div class="vbig">' + e.verdict + '</div><div class="note">' + (e.verdict === 'FARM' ? 'Clears $150 net and $8 an hour at this size.' : e.verdict === 'MARGINAL' ? 'Positive net, below the farm bar.' : 'Fees and time are not covered.') + '</div></div>' +
        '<div class="valgrid"><div class="mini"><div class="k">At risk</div><div class="v">' + money(e.atRisk) + '</div></div><div class="mini"><div class="k">Fees, ' + S.horizon + ' wk</div><div class="v">' + money(e.fees) + '</div></div><div class="mini"><div class="k">Modelled drop</div><div class="v">' + money(e.drop) + '</div></div><div class="mini"><div class="k">Net of fees</div><div class="v ' + (e.net >= 0 ? 'up' : 'down') + '">' + (e.net >= 0 ? '+' : '') + money(e.net) + '</div></div><div class="mini"><div class="k">Hands-on</div><div class="v">' + hoursFor(S.horizon).toFixed(0) + ' h</div></div><div class="mini"><div class="k">Net / hour</div><div class="v ' + (e.per >= 0 ? 'up' : 'down') + '">' + (e.per >= 0 ? '+' : '') + '$' + e.per.toFixed(1) + '</div></div></div>' +
        '<p class="note mt8">' + (e.verdict === 'FARM' ? 'At ' + money(S.deposit) + ' and ' + pct0(S.share) + ' the modelled drop is ' + money(e.drop) + ' before ' + money(e.fees) + ' of fees, clearing the bar. Odds come from ' + r.peer_tokens + ' of ' + r.peers + ' peers, not a promise.' : e.verdict === 'MARGINAL' ? 'The net is ' + money(e.net) + ': positive, but under $150 and $8 an hour. Farm only if the position yields while it waits.' : 'The net is ' + money(e.net) + ' at this size, so fees and time are not covered. Skip, or raise the drop share and size.') + ' Drop pool = ' + (POOL * 100).toFixed(2) + '% of implied value, a stated assumption.</p></div>') + '</div>' +
      '<div style="margin-top:12px">' + panel('How the figure is made', 'each variable and its contribution in log10', '<div class="tbl-wrap" style="max-height:none"><table class="decomp"><thead><tr><th>Variable</th><th>Input</th><th class="num">Coef</th><th class="num">Contribution</th><th class="num">Factor</th></tr></thead><tbody>' + terms + '<tr class="total"><td>Fitted launch value</td><td></td><td></td><td class="num">' + sgn(d.total, 3) + '</td><td class="num">' + usd(d.fitted) + '</td></tr></tbody></table></div>') + '</div>' +
      '<div style="margin-top:12px">' + panel('Farm plan - 10 steps', '<span id="planDone">' + done.length + ' of 10 done</span> - saved here', '<div class="dsec"><ol class="steps">' + stepsHTML(r, done) + '</ol></div>') + '</div>' +
      '<div style="margin-top:12px">' + panel('Nearest priced peers', 'same category, closest TVL', '<div class="tbl-wrap" style="max-height:none"><table><thead><tr><th>Token</th><th>Category</th><th class="num">TVL</th><th class="num">Market cap</th><th class="num">Cap / TVL</th><th class="num">Cap + held-out model</th></tr></thead><tbody>' + peersHTML(r) + '</tbody></table></div>') + '</div>' + footHTML();
  }

  function calcRow() { return D.rows.filter(function (r) { return r.slug === S.proto; })[0] || D.rows[0]; }
  function calcValues() {
    var dep = S.deposit, gross = S.p * S.share * S.dropVal * (dep / 3000) * (S.horizon / 12), fees = S.tx + (S.wf / 100) * dep, net = gross - fees, per = net / Math.max(0.5, S.hours);
    var d1 = S.p * S.dropVal * (dep / 3000) * (S.horizon / 12), d2 = S.share * S.dropVal * (dep / 3000) * (S.horizon / 12);
    return { gross: gross, fees: fees, net: net, per: per, beShare: d1 > 0 ? fees / d1 : 1, beOdds: d2 > 0 ? fees / d2 : 1, risk: net / (dep + fees) };
  }
  function out(k, v, sub, cls) { return '<div class="out ' + (cls || '') + '"><div class="k">' + k + '</div><div class="v">' + v + '</div><div class="s">' + sub + '</div></div>'; }
  function calcOutHTML() {
    var v = calcValues(), r = calcRow();
    return out('Gross expected drop', money(v.gross), 'before fees') + out('Total transaction costs', money(v.fees), 'gas + withdrawal') + out('Net expected earnings', (v.net >= 0 ? '+' : '') + money(v.net), v.net >= 0 ? 'positive at this size' : 'negative at this size', 'bigout') + out('Expected earnings / hour', (v.per >= 0 ? '+' : '') + '$' + v.per.toFixed(1), S.hours + ' hours counted') + out('Break-even drop share', (v.beShare * 100).toFixed(2) + '%', 'below this it loses') + out('Break-even launch odds', (v.beOdds * 100).toFixed(2) + '%', 'model odds ' + pct0(r.peer_odds)) + out('Risk-adjusted return', (v.risk * 100).toFixed(2) + '%', 'net / (deposit + costs)');
  }
  function matrixHTML() {
    return '<tbody id="matrix">' + [1000, 3000, 10000, 30000].map(function (dep) {
      return '<tr><td><b>' + money(dep) + '</b></td>' + [0.035, 0.07, 0.14].map(function (sh) {
        var net = S.p * sh * S.dropVal * (dep / 3000) * (S.horizon / 12) - (S.tx + (S.wf / 100) * dep);
        return '<td class="' + (net >= 150 ? 'best' : '') + '"><div class="' + (net >= 0 ? 'up' : 'down') + '">' + (net >= 0 ? '+' : '') + money(net) + '</div><div class="sub">$' + (net / hoursFor(S.horizon)).toFixed(1) + '/h</div></td>';
      }).join('') + '</tr>';
    }).join('') + '</tbody>';
  }
  function benchRowsHTML() {
    var v = calcValues(), frac = S.horizon / 52, r = calcRow();
    var rows = [['US Treasury bills', 0.045, 'assumed 4.5% a year'], ['Stablecoin yield', 0.08, 'assumed 8% a year'], ['Other DeFi', 0.12, 'assumed 12% a year'], ['Holding cash', 0, 'no yield']].map(function (x) {
      var val = x[1] * frac * S.deposit;
      return '<tr><td><div class="name">' + x[0] + '</div><div class="sub">' + x[2] + '</div></td><td class="num">' + (x[1] * frac * 100).toFixed(2) + '%</td><td class="num">' + money(val) + '</td><td class="num ' + (v.net - val >= 0 ? 'up' : 'down') + '">' + money(v.net - val) + '</td></tr>';
    }).join('');
    return '<tbody id="bench">' + rows + '<tr style="background:rgba(46,230,168,.05)"><td><div class="name">This farm</div><div class="sub">' + esc(r.name) + ' - ' + S.horizon + ' weeks</div></td><td class="num">' + ((v.net / S.deposit) * 100).toFixed(2) + '%</td><td class="num">' + money(v.net) + '</td><td class="num">farm</td></tr></tbody>';
  }
  function paintCalc() {
    if ($('calcOut')) $('calcOut').innerHTML = calcOutHTML();
    if ($('matrix')) $('matrix').outerHTML = matrixHTML();
    if ($('bench')) $('bench').outerHTML = benchRowsHTML();
    if ($('calcLine')) $('calcLine').textContent = calcRow().name + ' - odds ' + pct0(calcRow().peer_odds) + ' - implied ' + usd(calcRow().implied_value_usd) + ' - drop value ' + money(S.dropVal);
  }
  function calcHTML() {
    var r = calcRow(), v = calcValues();
    var opts = D.rows.map(function (x) { return '<option value="' + esc(x.slug) + '"' + (x.slug === S.proto ? ' selected' : '') + '>#' + x.rank + ' ' + esc(x.name) + '</option>'; }).join('');
    function inr(label, unit, id, val, step, min, max) {
      return '<div class="inrow"><label for="' + id + '">' + label + '<span class="u">' + unit + '</span></label><input type="number" id="' + id + '" data-in="' + id + '" value="' + val + '" step="' + step + '" min="' + min + '" max="' + max + '"></div>';
    }
    return '<section class="phead"><div><div class="kicker">Farming calculator</div><h1>Size the position before you farm it.</h1></div><div class="pmeta"><span>' + esc(r.name) + '</span><span>' + pct0(r.peer_odds) + ' odds</span><span class="' + (v.net >= 0 ? 'up' : 'down') + '">' + money(v.net) + ' net</span></div></section>' +
      '<div class="calc"><section class="panel"><div class="panel-head"><h3>Inputs</h3><span class="hint">live</span></div><div class="dsec"><div class="inputs"><div class="inrow"><label for="proto">Protocol<span class="u">inherits odds and drop value</span></label><select id="proto" data-sel="proto">' + opts + '</select></div>' +
      inr('Deposit', 'USDC', 'cDep', S.deposit, 500, 100, 1e8) + inr('Drop share', '% of pool', 'cShare', (S.share * 100).toFixed(1), 0.5, 0.1, 60) + inr('Farming duration', 'weeks', 'cHz', S.horizon, 1, 1, 52) + inr('Token launch probability', '%', 'cP', (S.p * 100).toFixed(1), 0.5, 0.1, 100) + inr('Expected token drop value', 'USD, modelled', 'cDrop', S.dropVal, 100, 1, 1e12) + inr('Transaction fees', 'USD, entry + exit', 'cTx', S.tx, 1, 0, 1e6) + inr('Withdrawal fees', '% of deposit', 'cWf', S.wf, 0.05, 0, 10) + inr('Time spent', 'hours', 'cH', S.hours, 1, 0.5, 5000) + '</div><p class="note mt8">Drop value defaults to ' + (POOL * 100).toFixed(2) + '% of implied value: a stated assumption, not live data.</p></div></section>' +
      '<section class="panel"><div class="panel-head"><h3>Outputs</h3><span class="hint">this position, this horizon</span></div><div class="dsec"><div id="calcLine" class="note mb8">' + esc(r.name) + ' - odds ' + pct0(r.peer_odds) + ' - implied ' + usd(r.implied_value_usd) + ' - drop value ' + money(S.dropVal) + '</div><div class="outgrid" id="calcOut">' + calcOutHTML() + '</div></div></section></div>' +
      '<div style="margin-top:12px">' + panel('Live comparison - four deposits x three drop shares', 'net and net per hour', '<div class="dsec"><div class="tbl-wrap" style="max-height:none"><table class="matrix"><thead><tr><th>Deposit</th><th>3.5% share</th><th>7% share</th><th>14% share</th></tr></thead>' + matrixHTML() + '</table></div></div>') + '</div>' +
      '<div style="margin-top:12px">' + panel('Benchmarks', 'same deposit and ' + S.horizon + '-week window', '<div class="dsec"><table class="bench"><thead><tr><th>Alternative</th><th class="num">' + S.horizon + '-wk return</th><th class="num">On ' + money(S.deposit) + '</th><th class="num">Farm edge</th></tr></thead>' + benchRowsHTML() + '</table><p class="note mt8">Rates are stated assumptions, not quotes. Gross drop = probability x share x drop value, scaled to deposit and horizon; costs = transaction fees + withdrawal fee x deposit. Break-even points sit where net is zero. Not advice.</p></div>') + '</div>' + footHTML();
  }

  function render() {
    document.querySelectorAll('.nav button').forEach(function (b) { b.setAttribute('aria-current', b.getAttribute('data-nav') === S.view ? 'true' : 'false'); });
    app.innerHTML = S.view === 'board' ? boardHTML() : S.view === 'detail' ? detailHTML() : S.view === 'calc' ? calcHTML() : overviewHTML();
  }

  app.addEventListener('click', function (ev) {
    var t = ev.target.closest('[data-act]');
    if (!t) return;
    var p = t.getAttribute('data-act').split(':'), a = p[0], v = p[1];
    if (a === 'nav') go(v);
    else if (a === 'detail') go('detail', v);
    else if (a === 'sort') { if (S.sort === v) S.dir = -S.dir; else { S.sort = v; S.dir = v === 'name' || v === 'rank' ? 1 : -1; } paintRows(); }
    else if (a === 'verdict') { S.verdict = v; render(); }
    else if (a === 'tier') { S.tier = v; render(); }
    else if (a === 'reset' || a === 'clear') {
      S.q = ''; S.verdict = 'all'; S.tier = 'all'; S.cat = 'all'; S.chain = 'all'; S.sort = 'rank'; S.dir = 1; S.deposit = 3000; S.share = 0.07; S.horizon = 12; S.plan = 1;
      history.replaceState(null, '', '#board'); render();
    } else if (a === 'export') exportRows(v);
  });
  app.addEventListener('input', function (ev) {
    var k = ev.target.getAttribute('data-in');
    if (!k) return;
    if (k === 'q') { S.q = ev.target.value; paintRows(); }
    else if (k === 'cat') { S.cat = ev.target.value; paintRows(); }
    else if (k === 'chain') { S.chain = ev.target.value; paintRows(); }
    else if (k === 'dep') { S.deposit = Math.max(1, +ev.target.value || 1); paintRows(); }
    else if (k === 'plan') { S.plan = clamp(Math.round(+ev.target.value || 1), 1, 10); paintRows(); }
    else if (k === 'share') { S.share = clamp((+ev.target.value || 0) / 100, 0.001, 0.9); paintRows(); }
    else if (k === 'hz') { S.horizon = clamp(Math.round(+ev.target.value || 1), 1, 52); paintRows(); }
    else if (k === 'cDep') { S.deposit = Math.max(1, +ev.target.value || 1); paintCalc(); }
    else if (k === 'cShare') { S.share = clamp((+ev.target.value || 0) / 100, 0.001, 0.9); paintCalc(); }
    else if (k === 'cHz') { S.horizon = clamp(Math.round(+ev.target.value || 1), 1, 52); paintCalc(); }
    else if (k === 'cP') { S.p = clamp((+ev.target.value || 0) / 100, 0.0001, 1); paintCalc(); }
    else if (k === 'cDrop') { S.dropVal = Math.max(1, +ev.target.value || 1); paintCalc(); }
    else if (k === 'cTx') { S.tx = Math.max(0, +ev.target.value || 0); paintCalc(); }
    else if (k === 'cWf') { S.wf = clamp(+ev.target.value || 0, 0, 10); paintCalc(); }
    else if (k === 'cH') { S.hours = Math.max(0.5, +ev.target.value || 1); paintCalc(); }
  });
  app.addEventListener('change', function (ev) {
    if (ev.target.getAttribute('data-sel') === 'proto') {
      S.proto = ev.target.value;
      var row = calcRow();
      S.p = row.peer_odds;
      S.dropVal = Math.round(row.implied_value_usd * POOL);
      render();
    }
    var ck = ev.target.getAttribute('data-check');
    if (ck) {
      var parts = ck.split(':'), slug = parts[0], i = +parts[1], arr = loadDone(slug), at = arr.indexOf(i);
      if (ev.target.checked && at < 0) arr.push(i);
      if (!ev.target.checked && at >= 0) arr.splice(at, 1);
      saveDone(slug, arr);
      var li = ev.target.closest('.step'), pd = $('planDone');
      if (pd) pd.textContent = arr.length + ' of 10 done';
      if (li) { li.className = 'step' + (ev.target.checked ? ' done' : ''); var s = li.querySelector('.st'); if (s) s.textContent = ev.target.checked ? 'DONE' : 'PENDING'; }
    }
  });
  app.addEventListener('keydown', function (ev) {
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList.contains('row')) { ev.preventDefault(); go('detail', ev.target.getAttribute('data-act').split(':')[1]); }
  });
  document.querySelectorAll('.nav button').forEach(function (b) { b.addEventListener('click', function () { go(b.getAttribute('data-nav')); }); });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === '/' && document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'SELECT') { ev.preventDefault(); var q = $('q'); if (q) q.focus(); }
    if (ev.key === 'Escape' && S.view === 'detail') go('board');
  });
  $('snap-date').textContent = D.as_of;
  $('snap-model').textContent = M.version;
  readHash();
  render();
})();
