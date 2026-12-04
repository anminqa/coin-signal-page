// 지표 계산 · 종합 점수 · 매수/매도 신호 · 백테스트
// 브라우저(window.Signals)와 Node(require) 양쪽에서 쓴다.
(function (root) {
  'use strict';

  function sma(v, n) {
    const out = new Array(v.length).fill(null);
    let s = 0;
    for (let i = 0; i < v.length; i++) {
      s += v[i];
      if (i >= n) s -= v[i - n];
      if (i >= n - 1) out[i] = s / n;
    }
    return out;
  }

  function ema(v, n) {
    const out = new Array(v.length).fill(null);
    const k = 2 / (n + 1);
    let prev = null, start = -1;
    for (let i = 0; i < v.length; i++) {
      if (v[i] == null) continue;
      if (start < 0) start = i;
      if (i - start < n - 1) continue;
      if (prev == null) {
        let s = 0;
        for (let j = i - n + 1; j <= i; j++) s += v[j];
        prev = s / n;
      } else prev = v[i] * k + prev * (1 - k);
      out[i] = prev;
    }
    return out;
  }

  function rsi(c, n = 14) {
    const out = new Array(c.length).fill(null);
    let g = 0, l = 0;
    for (let i = 1; i < c.length; i++) {
      const d = c[i] - c[i - 1];
      const up = Math.max(d, 0), dn = Math.max(-d, 0);
      if (i <= n) {
        g += up; l += dn;
        if (i === n) { g /= n; l /= n; }
        else continue;
      } else {
        g = (g * (n - 1) + up) / n;
        l = (l * (n - 1) + dn) / n;
      }
      out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    }
    return out;
  }

  function macd(c, f = 12, s = 26, sig = 9) {
    const ef = ema(c, f), es = ema(c, s);
    const line = c.map((_, i) => (ef[i] == null || es[i] == null ? null : ef[i] - es[i]));
    const signal = ema(line, sig);
    const hist = line.map((x, i) => (x == null || signal[i] == null ? null : x - signal[i]));
    return { line, signal, hist };
  }

  function bollinger(c, n = 20, k = 2) {
    const mid = sma(c, n);
    const upper = [], lower = [];
    for (let i = 0; i < c.length; i++) {
      if (mid[i] == null) { upper.push(null); lower.push(null); continue; }
      let v = 0;
      for (let j = i - n + 1; j <= i; j++) v += (c[j] - mid[i]) ** 2;
      const sd = Math.sqrt(v / n);
      upper.push(mid[i] + k * sd);
      lower.push(mid[i] - k * sd);
    }
    return { mid, upper, lower };
  }

  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  // 지표별 가중치 (합 100)
  const WEIGHTS = { trend: 30, macd: 25, rsi: 25, bb: 20 };

  // 봉마다 지표별 점수(-1~+1)와 종합 점수(-100~+100)를 계산
  function analyze(candles) {
    const c = candles.map(x => x.close);
    const ma20 = sma(c, 20), ma60 = sma(c, 60);
    const r = rsi(c, 14);
    const m = macd(c);
    const bb = bollinger(c, 20, 2);
    const parts = [], score = [];

    for (let i = 0; i < c.length; i++) {
      if (ma60[i] == null || m.hist[i] == null || m.hist[i - 1] == null || r[i] == null || r[i - 1] == null || bb.mid[i] == null) {
        parts.push(null); score.push(null); continue;
      }
      // 추세: 가격이 20일선 위인지, 20일선이 60일선 위인지
      const trend = (c[i] > ma20[i] ? 0.5 : -0.5) + (ma20[i] > ma60[i] ? 0.5 : -0.5);
      // MACD: 히스토그램 부호와 방향
      const h = m.hist[i], hp = m.hist[i - 1];
      const macdS = h > 0 ? (h >= hp ? 1 : 0.4) : (h <= hp ? -1 : -0.4);
      // RSI: 과매도(30↓)에서 고개를 들면 매수, 과매수(70↑)에서 꺾이면 매도. 그 사이는 50선 위/아래로 약하게
      const ru = r[i] > r[i - 1];
      let rsiS;
      if (r[i] <= 30) rsiS = ru ? 1 : 0.5;
      else if (r[i] >= 70) rsiS = ru ? -0.5 : -1;
      else rsiS = clamp((r[i] - 50) / 20, -1, 1) * 0.6;
      // 볼린저: 하단 밖이면 반등 기대(매수), 상단 밖이면 과열(매도). 안쪽은 중심선 위/아래로 약하게
      let bbS;
      if (c[i] < bb.lower[i]) bbS = 1;
      else if (c[i] > bb.upper[i]) bbS = -1;
      else bbS = c[i] > bb.mid[i] ? 0.4 : -0.4;

      const p = { trend, macd: macdS, rsi: rsiS, bb: bbS };
      parts.push(p);
      score.push(Math.round(
        p.trend * WEIGHTS.trend + p.macd * WEIGHTS.macd + p.rsi * WEIGHTS.rsi + p.bb * WEIGHTS.bb));
    }
    return { ma20, ma60, rsi: r, macd: m, bb, parts, score };
  }

  // 점수가 +기준선을 위로 뚫으면 매수, -기준선을 아래로 뚫으면 매도. 매수·매도는 번갈아 낸다.
  // 마지막 봉은 아직 진행 중이라 신호 확정에서 뺀다 (live=true면 포함).
  function signals(score, threshold = 35, { includeLast = false } = {}) {
    const out = [];
    let pos = 0; // 0=관망, 1=보유
    const end = includeLast ? score.length : score.length - 1;
    for (let i = 1; i < end; i++) {
      const s = score[i], sp = score[i - 1];
      if (s == null || sp == null) continue;
      if (pos === 0 && sp < threshold && s >= threshold) { out.push({ i, type: 'buy', score: s }); pos = 1; }
      else if (pos === 1 && sp > -threshold && s <= -threshold) { out.push({ i, type: 'sell', score: s }); pos = 0; }
    }
    return out;
  }

  // 신호대로 사고팔았을 때 (종가 체결, 수수료 편도 feeRate)
  function backtest(candles, sigs, feeRate = 0.0004) {
    let equity = 1, entry = null;
    const trades = [];
    for (const s of sigs) {
      const px = candles[s.i].close;
      if (s.type === 'buy') entry = { i: s.i, px };
      else if (entry) {
        const ret = (px * (1 - feeRate)) / (entry.px * (1 + feeRate)) - 1;
        equity *= 1 + ret;
        trades.push({ from: entry.i, to: s.i, ret });
        entry = null;
      }
    }
    let open = null;
    if (entry) {
      const px = candles[candles.length - 1].close;
      open = { from: entry.i, ret: px / (entry.px * (1 + feeRate)) - 1 };
      equity *= 1 + open.ret;
    }
    const first = sigs.length ? sigs[0].i : null;
    const wins = trades.filter(t => t.ret > 0).length;
    return {
      total: equity - 1,
      trades,
      open,
      winRate: trades.length ? wins / trades.length : null,
      firstIndex: first,
    };
  }

  function verdict(s) {
    if (s == null) return { label: '데이터 부족', tone: 'none' };
    if (s >= 60) return { label: '강한 매수', tone: 'buy2' };
    if (s >= 25) return { label: '매수 우세', tone: 'buy' };
    if (s > -25) return { label: '중립', tone: 'neutral' };
    if (s > -60) return { label: '매도 우세', tone: 'sell' };
    return { label: '강한 매도', tone: 'sell2' };
  }

  // Wilder ATR
  function atr(d, n = 14) {
    const out = new Array(d.length).fill(null);
    let a = null, s = 0;
    for (let i = 0; i < d.length; i++) {
      const x = d[i];
      const tr = i ? Math.max(x.high - x.low, Math.abs(x.high - d[i - 1].close), Math.abs(x.low - d[i - 1].close)) : x.high - x.low;
      if (i < n - 1) { s += tr; continue; }
      if (a == null) a = (s + tr) / n;
      else a = (a * (n - 1) + tr) / n;
      out[i] = a;
    }
    return out;
  }

  // ===== 추세 시스템 (일봉, 2021.06~2024.06에서 설정 선택 → 2024.07~2026.12에서 확인) =====
  // 매수: 비트코인 종가 > BTC 100일선  AND  코인 종가 > 100일선  AND  종가 > 직전 55일 최고가
  // 매도: 종가 < 보유 중 최고 종가 − 2.5 × ATR14
  // 신호는 그 봉 종가로 판단하고, 다음 봉 시가에 체결한다.
  const TREND = { n: 55, k: 2.5, ma: 100, cost: 0.0009 };

  // d: [{time, open, high, low, close}], regimeAt(i) → true/false/undefined (그 봉 날짜의 BTC 국면)
  // opts.from: 이 인덱스 봉부터만 진입 신호를 낸다 (모의투자 시작일용, 기본 0)
  // opts.side: 'long'(현물, 기본) | 'short' | 'both'(선물 롱+숏)
  // opts.funding: 선물 펀딩비, 보유 하루당 비율 (롱·숏 모두 내는 것으로 보수적으로 계산)
  // 숏 규칙 (롱을 뒤집음): BTC < 100일선 AND 코인 ≤ 100일선 AND 종가 < 직전 55일 최저가 → 다음 시가 숏
  //                      종가 > 보유 중 최저 종가 + 2.5×ATR → 다음 시가 청산
  // 추세 시스템. P: { n, k (롱), nS, kS (숏, 없으면 롱과 같음), ma, cost }
  // opts: side 'long'|'short'|'both', from, funding(봉당, 양쪽) 또는 fundLong/fundShort,
  //       coinUpAt(i) → 코인 국면 true/false/undefined (없으면 같은 봉 종가 vs ma), maLine(그릴 100일선),
  //       sizeAt(i) → 진입 비중 0~1 (신호 봉 기준)
  function trendSystem(d, regimeAt, P = TREND, opts = {}) {
    const from = opts.from || 0, side = opts.side || 'long';
    const fL = opts.fundLong ?? opts.funding ?? 0, fS = opts.fundShort ?? opts.funding ?? 0;
    const nL = P.n, nS = P.nS || P.n, kL = P.k, kS = P.kS || P.k;
    const c = d.map(x => x.close);
    const ma = opts.maLine || sma(c, P.ma), at = atr(d, 14);
    const longOK = opts.coinUpAt ? i => opts.coinUpAt(i) === true : i => ma[i] != null && d[i].close >= ma[i];
    const shortOK = opts.coinUpAt ? i => opts.coinUpAt(i) === false : i => ma[i] != null && d[i].close <= ma[i];
    const chan = (n, hi) => d.map((_, i) => {
      if (i < n) return null;
      let m = hi ? -Infinity : Infinity;
      for (let j = i - n; j < i; j++) m = hi ? Math.max(m, d[j].high) : Math.min(m, d[j].low);
      return m;
    });
    const hh = chan(nL, true), ll = chan(nS, false);
    const posRet = (p, px, i) => (p.side === 'short' ? 1 - px / p.entry : px / p.entry - 1) - (p.side === 'short' ? fS : fL) * (i - p.entryI);
    const sizeAt = i => opts.sizeAt ? opts.sizeAt(i) ?? 1 : 1;
    const stop = new Array(d.length).fill(null);
    const sigs = [], trades = [];
    let pos = null, pending = null, pendSize = 1;
    for (let i = 1; i < d.length; i++) {
      if ((pending === 'buy' || pending === 'short') && !pos) {
        const sh = pending === 'short';
        pos = { side: sh ? 'short' : 'long', entryI: i, entry: d[i].open * (sh ? 1 - P.cost : 1 + P.cost), peak: d[i].close, size: pendSize };
      } else if ((pending === 'sell' || pending === 'cover') && pos) {
        const exit = d[i].open * (pos.side === 'short' ? 1 + P.cost : 1 - P.cost);
        trades.push({ side: pos.side, entryI: pos.entryI, exitI: i, entry: pos.entry, exit, size: pos.size, ret: posRet(pos, exit, i) });
        pos = null;
      }
      pending = null;
      if (pos) {
        // peak: 롱은 보유 중 최고 종가, 숏은 보유 중 최저 종가
        if (pos.side === 'long') {
          pos.peak = Math.max(pos.peak, d[i].close);
          if (at[i] != null) {
            stop[i] = pos.peak - kL * at[i];
            if (d[i].close < stop[i]) { pending = 'sell'; sigs.push({ i, type: 'sell' }); }
          }
        } else {
          pos.peak = Math.min(pos.peak, d[i].close);
          if (at[i] != null) {
            stop[i] = pos.peak + kS * at[i];
            if (d[i].close > stop[i]) { pending = 'cover'; sigs.push({ i, type: 'cover' }); }
          }
        }
      } else if (i >= from && at[i] != null) {
        const r = regimeAt(i);
        if (side !== 'short' && r && longOK(i) && hh[i] != null && d[i].close > hh[i]) {
          pending = 'buy'; pendSize = sizeAt(i); sigs.push({ i, type: 'buy', size: pendSize });
        } else if (side !== 'long' && r === false && shortOK(i) && ll[i] != null && d[i].close < ll[i]) {
          pending = 'short'; pendSize = sizeAt(i); sigs.push({ i, type: 'short', size: pendSize });
        }
      }
    }
    const L = d.length - 1;
    let total = 1;
    trades.forEach(t => total *= 1 + t.size * t.ret);
    const openRet = pos ? posRet(pos, d[L].close, L) : null;
    if (pos) total *= 1 + pos.size * openRet;
    return {
      ma, hh, ll, atr: at, stop, sigs, trades, pos, pending, pendSize, openRet, total: total - 1,
      now: {
        regime: regimeAt(L), coinUp: opts.coinUpAt ? opts.coinUpAt(L) : (ma[L] == null ? undefined : d[L].close >= ma[L]),
        close: d[L].close, ma: ma[L], hh: hh[L], ll: ll[L], stop: stop[L], atr: at[L], size: sizeAt(L),
        // 지금 사면 / 숏 잡으면 처음 손절선 (체결 봉 종가를 지금 값으로 추정)
        stopIfBuy: at[L] != null ? d[L].close - kL * at[L] : null,
        stopIfShort: at[L] != null ? d[L].close + kS * at[L] : null,
        // 진입선을 돌파/이탈해서 들어가게 되면 손절선 (진입선 기준 추정)
        stopIfBreakout: at[L] != null && hh[L] != null ? hh[L] - kL * at[L] : null,
        stopIfBreakdown: at[L] != null && ll[L] != null ? ll[L] + kS * at[L] : null,
      },
    };
  }

  // ===== 예약 주문 시스템 (2026-12-03 검증, 하루 한 번 확인용) =====
  // 확인 시점(isCheck)마다 거래소에 걸어 둘 주문을 정한다.
  //  - 포지션 없음: 국면이 롱이면 '직전 120봉(이번 봉 포함) 최고가'에 매수 스탑 주문, 숏이면 최저가에 매도 스탑 주문.
  //    주문과 함께 손절 주문(진입선 ∓ 2.5×ATR)을 건다.
  //  - 보유 중: 확인 시점 종가로 최고(숏은 최저) 종가를 갱신하고, 손절가를 '최고 종가 − 2.5×ATR'로 올린다(내리지 않음).
  // 주문은 봉 안에서 체결된다: 진입은 max(진입선, 시가), 손절은 min(손절가, 시가) (숏은 반대).
  // d: 마감된 봉만. opts: regimeAt(i) → 1 | -1 | 0, sizeAt(i) → 0~1, isCheck(i) → bool, n, k, cost(편도), fundPerBar
  const RESTING = { n: 120, k: 2.5, cost: 0.00135, fundPerDay: 0.0003 };
  function restingSystem(d, opts = {}) {
    const n = opts.n || RESTING.n, k = opts.k || RESTING.k, cost = opts.cost ?? RESTING.cost, fund = opts.fundPerBar ?? 0;
    const at = atr(d, 14), regimeAt = opts.regimeAt, sizeAt = opts.sizeAt || (() => 1), isCheck = opts.isCheck || (() => true);
    const hiN = new Array(d.length).fill(null), loN = new Array(d.length).fill(null);
    for (let i = n; i < d.length; i++) { // 직전 n봉 + 이번 봉
      let h = d[i].high, l = d[i].low;
      for (let j = i - n; j < i; j++) { if (d[j].high > h) h = d[j].high; if (d[j].low < l) l = d[j].low; }
      hiN[i] = h; loN[i] = l;
    }
    const stopLine = new Array(d.length).fill(null), trigLine = new Array(d.length).fill(null), sideAt = new Array(d.length).fill(0);
    const trades = [];
    let pos = null, ord = null, lastCheck = null;
    const exit = (px, i, why) => {
      const g = pos.dir * (px / pos.e - 1) - 2 * cost - fund * (i - pos.i0);
      trades.push({ dir: pos.dir, entryI: pos.i0, exitI: i, entry: pos.e, exit: px, size: pos.size, stop0: pos.stop0,
        R: (pos.dir * (px - pos.e) - 2 * cost * pos.e) / pos.r1, ret: pos.size * g, why });
      pos = null;
    };
    const makeOrder = i => {
      if (at[i] == null || hiN[i] == null) return null;
      const r = regimeAt(i);
      if (r === 1) return { dir: 1, lv: hiN[i], stop: hiN[i] - k * at[i], size: sizeAt(i), atI: i };
      if (r === -1) return { dir: -1, lv: loN[i], stop: loN[i] + k * at[i], size: sizeAt(i), atI: i };
      return null;
    };
    for (let i = 1; i < d.length; i++) {
      const x = d[i];
      if (pos) { const hit = pos.dir > 0 ? x.low <= pos.stop : x.high >= pos.stop;
        if (hit) exit(pos.dir > 0 ? Math.min(pos.stop, x.open) : Math.max(pos.stop, x.open), i, 'stop'); }
      if (!pos && ord) {
        const hit = ord.dir > 0 ? x.high > ord.lv : x.low < ord.lv;
        if (hit) {
          const px = ord.dir > 0 ? Math.max(ord.lv, x.open) : Math.min(ord.lv, x.open);
          pos = { dir: ord.dir, e: px, stop: ord.stop, stop0: ord.stop, r1: Math.abs(px - ord.stop), peak: px, i0: i, size: ord.size };
          ord = null;
          if (pos.dir > 0 ? x.low <= pos.stop : x.high >= pos.stop) exit(pos.stop, i, 'stop');
        }
      }
      if (isCheck(i)) {
        lastCheck = i;
        if (pos) {
          pos.peak = pos.dir > 0 ? Math.max(pos.peak, x.close) : Math.min(pos.peak, x.close);
          if (at[i] != null) { const st = pos.peak - pos.dir * k * at[i]; pos.stop = pos.dir > 0 ? Math.max(pos.stop, st) : Math.min(pos.stop, st); }
        }
        ord = pos ? null : makeOrder(i);
      }
      if (pos) { stopLine[i] = pos.stop; sideAt[i] = pos.dir; }
      if (ord) trigLine[i] = ord.lv;
    }
    // 지금 확인한다면 (마지막 마감 봉 기준): 걸어 둘 주문
    const L = d.length - 1;
    let plan = null;
    if (pos) {
      const peak = pos.dir > 0 ? Math.max(pos.peak, d[L].close) : Math.min(pos.peak, d[L].close);
      const st = at[L] == null ? pos.stop : peak - pos.dir * k * at[L];
      plan = { type: 'hold', dir: pos.dir, stop: pos.dir > 0 ? Math.max(pos.stop, st) : Math.min(pos.stop, st), prevStop: pos.stop, peak };
    } else {
      const o = makeOrder(L);
      plan = o ? Object.assign({ type: 'order' }, o) : { type: 'none', regime: regimeAt(L) };
    }
    return { atr: at, hiN, loN, stopLine, trigLine, sideAt, trades, pos, ord, plan, lastCheck };
  }

  // ===== 알림 시스템 (2026-12-03, 바이비트 검증) =====
  // 4시간봉이 마감될 때마다 판단한다.
  //  - 포지션 없음: 국면이 롱이고 종가가 직전 n봉 최고가 위로 마감 → 진입 신호(알림). delay봉 뒤 시가에 시장가 진입.
  //    손절 = 진입가 ∓ k×ATR(신호 봉). 숏은 반대.
  //  - 보유 중: 봉이 마감될 때마다 '최고 종가 − k×ATR'로 손절가를 올린다(내리지 않음). 손절은 봉 안에서 min(손절가, 시가)로 체결.
  function alertSystem(d, opts = {}) {
    const n = opts.n || 120, k = opts.k || 2.5, cost = opts.cost ?? 0.001, fund = opts.fundPerBar ?? 0, delay = opts.delay || 1;
    const tpR = opts.tpR ?? 3, tpFrac = opts.tpFrac ?? 0.5; // 3R에 닿으면 절반 익절, 나머지는 손절선을 따라가며 끝까지 (2026-12-04)
    const at = atr(d, 14), regimeAt = opts.regimeAt, sizeAt = opts.sizeAt || (() => 1);
    const hiN = new Array(d.length).fill(null), loN = new Array(d.length).fill(null); // 직전 n봉(이번 봉 제외)
    for (let i = n; i < d.length; i++) {
      let h = -Infinity, l = Infinity;
      for (let j = i - n; j < i; j++) { if (d[j].high > h) h = d[j].high; if (d[j].low < l) l = d[j].low; }
      hiN[i] = h; loN[i] = l;
    }
    const stopLine = new Array(d.length).fill(null), sideAt = new Array(d.length).fill(0), trades = [], sigs = [];
    let pos = null, pend = null, prevStop = null;
    const exit = (px, i) => {
      const g1 = x => pos.dir * (x / pos.e - 1) - 2 * cost, R1 = x => (pos.dir * (x - pos.e) - 2 * cost * pos.e) / pos.r1;
      const h = pos.tpI != null ? tpFrac : 0, g = (h ? h * (g1(pos.tpPx) - fund * (pos.tpI - pos.i0)) : 0) + (1 - h) * (g1(px) - fund * (i - pos.i0));
      trades.push({ dir: pos.dir, entryI: pos.i0, exitI: i, sigI: pos.sigI, entry: pos.e, exit: px, size: pos.size, stop0: pos.stop0,
        tpI: pos.tpI, tpPx: pos.tpPx, R: (h ? h * R1(pos.tpPx) : 0) + (1 - h) * R1(px), ret: pos.size * g });
      pos = null;
    };
    const takeTp = (x, i) => { if (!pos || !pos.tp || pos.tpI != null) return; if (pos.dir > 0 ? x.high >= pos.tp : x.low <= pos.tp) { pos.tpI = i; pos.tpPx = pos.dir > 0 ? Math.max(pos.tp, x.open) : Math.min(pos.tp, x.open); } };
    for (let i = n + 1; i < d.length; i++) {
      const x = d[i];
      if (pend && i === pend.i) {
        const px = x.open, st = px - pend.dir * k * at[i - 1];
        pos = { dir: pend.dir, e: px, stop: st, stop0: st, r1: Math.abs(px - st), peak: px, i0: i, sigI: pend.sigI, size: pend.size };
        pos.tp = tpR ? px + pend.dir * tpR * pos.r1 : null;
        pend = null;
      }
      prevStop = pos ? pos.stop : null;
      if (pos && (pos.dir > 0 ? x.low <= pos.stop : x.high >= pos.stop)) exit(pos.dir > 0 ? Math.min(pos.stop, x.open) : Math.max(pos.stop, x.open), i);
      takeTp(x, i);
      if (pos) {
        pos.peak = pos.dir > 0 ? Math.max(pos.peak, x.close) : Math.min(pos.peak, x.close);
        if (at[i] != null) { const st = pos.peak - pos.dir * k * at[i]; pos.stop = pos.dir > 0 ? Math.max(pos.stop, st) : Math.min(pos.stop, st); }
      }
      if (!pos && !pend && at[i] != null) {
        const r = regimeAt(i);
        if (r === 1 && x.close > hiN[i]) { pend = { dir: 1, i: i + delay, sigI: i, size: sizeAt(i) }; sigs.push({ i, dir: 1 }); }
        else if (r === -1 && x.close < loN[i]) { pend = { dir: -1, i: i + delay, sigI: i, size: sizeAt(i) }; sigs.push({ i, dir: -1 }); }
      }
      if (pos) { stopLine[i] = pos.stop; sideAt[i] = pos.dir; }
    }
    // 지금 할 일 (마지막 마감 봉 기준)
    const L = d.length - 1;
    let plan;
    if (pend) plan = { type: 'enter', dir: pend.dir, sigI: pend.sigI, stopDist: k * at[L], size: pend.size, tpR, tpFrac };
    else if (pos) plan = { type: 'hold', dir: pos.dir, stop: pos.stop, prevStop, tp: pos.tp, tpI: pos.tpI, tpPx: pos.tpPx, tpFrac, peak: pos.peak, fresh: L - pos.sigI <= 3, stopDist: k * at[L] };
    else {
      const r = regimeAt(L);
      if (r === 0) plan = { type: 'none' };
      else { // 다음 봉의 기준선 = 이번 봉까지 n봉의 최고(최저)가
        let h = -Infinity, l = Infinity;
        for (let j = L - n + 1; j <= L; j++) { if (d[j].high > h) h = d[j].high; if (d[j].low < l) l = d[j].low; }
        plan = { type: 'watch', dir: r, lv: r > 0 ? h : l, stopDist: k * at[L], size: sizeAt(L) };
      }
    }
    return { atr: at, hiN, loN, stopLine, sideAt, trades, sigs, pos, pend, plan };
  }


  // ---------- EMA 규칙: 일봉 EMA 10/30 교차 (2026-12-04 추가, validation/indicators) ----------
  // 일봉 마감에 빠른 EMA가 느린 EMA를 위로 뚫으면 롱, 아래로 뚫으면 숏 (방향 필터 없음). 다음 일봉 시가에 진입.
  // 손절: 신호 봉 종가 ∓ k×ATR14 거리, 일봉 마감마다 최고(최저) 종가 − k×ATR로 따라 옮김. 반대 교차 마감 때 종가로 정리.
  function emaCrossSystem(d, opts = {}) {
    const f = opts.fast || 10, sl = opts.slow || 30, k = opts.k || 2.5, cost = opts.cost ?? 0.001, fundPerBar = opts.fundPerBar ?? 0.0003, tpR = opts.tpR ?? 3, tpFrac = opts.tpFrac ?? 0.5;
    const emaA = (a, p) => { const r = new Array(a.length).fill(null), w = 2 / (p + 1); let e = null; for (let i = 0; i < a.length; i++) { e = e == null ? a[i] : a[i] * w + e * (1 - w); if (i >= p - 1) r[i] = e; } return r; };
    const C = d.map(x => x.close), F = emaA(C, f), L = emaA(C, sl), at = atr(d, 14), trades = [], stopLine = new Array(d.length).fill(null), sideAt = new Array(d.length).fill(0);
    let pos = null, pend = null;
    const close = (i, x, why) => { const g1 = p => pos.dir * (p / pos.e - 1) - 2 * cost, R1 = p => (pos.dir * (p - pos.e) - 2 * cost * pos.e) / pos.r1;
      const h = pos.tpI != null ? tpFrac : 0, g = (h ? h * (g1(pos.tpPx) - fundPerBar * (pos.tpI - pos.i0 + 1)) : 0) + (1 - h) * (g1(x) - fundPerBar * (i - pos.i0 + 1));
      trades.push({ dir: pos.dir, entryI: pos.i0, exitI: i, sigI: pos.sigI, entry: pos.e, exit: x, size: pos.size, tpI: pos.tpI, tpPx: pos.tpPx, R: (h ? h * R1(pos.tpPx) : 0) + (1 - h) * R1(x), ret: pos.size * g, why }); pos = null; };
    for (let i = sl; i < d.length; i++) {
      const x = d[i];
      if (pend) { const dist = Math.abs(x.open - pend.stopRef); if (dist > 0 && dist / x.open < 0.2) pos = { dir: pend.dir, e: x.open, stop: x.open - pend.dir * dist, r1: dist, pk: x.open, i0: i, sigI: pend.sigI, size: pend.size, prevStop: null, tp: tpR ? x.open + pend.dir * tpR * dist : null }; pend = null; }
      if (pos) {
        stopLine[i] = pos.stop; sideAt[i] = pos.dir;
        if (pos.dir > 0 ? x.low <= pos.stop : x.high >= pos.stop) close(i, pos.dir > 0 ? Math.min(pos.stop, x.open) : Math.max(pos.stop, x.open), 'stop');
        if (pos && pos.tp && pos.tpI == null && (pos.dir > 0 ? x.high >= pos.tp : x.low <= pos.tp)) { pos.tpI = i; pos.tpPx = pos.dir > 0 ? Math.max(pos.tp, x.open) : Math.min(pos.tp, x.open); }
        if (!pos) {}
        else if (pos.dir > 0 ? F[i] < L[i] : F[i] > L[i]) close(i, x.close, 'cross');
        else { pos.prevStop = pos.stop; pos.pk = pos.dir > 0 ? Math.max(pos.pk, x.close) : Math.min(pos.pk, x.close); const ns = pos.pk - pos.dir * k * at[i]; if (pos.dir > 0 ? ns > pos.stop : ns < pos.stop) pos.stop = ns; }
      }
      if (!pos && at[i] && F[i - 1] != null) {
        const dir = F[i] > L[i] && F[i - 1] <= L[i - 1] ? 1 : F[i] < L[i] && F[i - 1] >= L[i - 1] ? -1 : 0;
        if (dir) pend = { dir, stopRef: x.close - dir * k * at[i], sigI: i, size: Math.min(1, 0.035 / (at[i] / x.close)) };
      }
    }
    return { F, L, atr: at, trades, pos, pend, stopLine, sideAt, tpR, tpFrac };
  }

  const api = { sma, ema, rsi, macd, bollinger, atr, analyze, signals, backtest, verdict, WEIGHTS, TREND, trendSystem, RESTING, restingSystem, alertSystem, emaCrossSystem };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Signals = api;
})(typeof window !== 'undefined' ? window : globalThis);
