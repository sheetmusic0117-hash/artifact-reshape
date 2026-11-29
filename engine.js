/*
 * 聖遺物重塑模擬核心（精確窮舉，不是隨機模擬）
 *
 * 模型：
 *  - 每次強化等機率落在 4 個詞條之一（各 1/4）。
 *  - 每次命中的數值等機率為第七～第十檔之一（各 1/4）。
 *  - 保底：結果出來後，若選中兩詞條的強化命中合計 < 保底，
 *    就逐次從「未選中詞條的命中」隨機拿走 1 次（依命中次數加權），
 *    再隨機（各 1/2）加到兩個選中詞條之一，直到合計 = 保底。
 *    被搬動的那次命中會重新抽檔位（檔位仍各 1/4）。
   *  - 重塑會保留四個詞條的初始值，只重抽強化。
 *  - 初始值由目前數值推算成機率分佈（infer），收益與成功率對整個分佈取期望。
 *
 * 收益 = Σ 比例_i × 數值_i ÷ 詞條 i 的平均單次值
 * （比例 1 的詞條每命中一次平均 +1 分）
 *
 * 同時可在瀏覽器（window.RE）與 Node（module.exports）使用。
 */
(function (root) {
  'use strict';

  // 五星聖遺物副詞條單次數值（第七～第十檔）
  const STATS = [
    { id: 'hp',   name: '生命值',       tiers: [209.13, 239.00, 268.88, 298.75], pct: false },
    { id: 'atk',  name: '攻擊力',       tiers: [13.62, 15.55, 17.51, 19.45],     pct: false },
    { id: 'def',  name: '防禦力',       tiers: [16.20, 18.52, 20.83, 23.15],     pct: false },
    { id: 'em',   name: '元素精通',     tiers: [16.32, 18.65, 20.98, 23.31],     pct: false },
    { id: 'hpp',  name: '生命值%',      tiers: [4.08, 4.66, 5.25, 5.83],         pct: true },
    { id: 'atkp', name: '攻擊力%',      tiers: [4.08, 4.66, 5.25, 5.83],         pct: true },
    { id: 'defp', name: '防禦力%',      tiers: [5.10, 5.83, 6.56, 7.29],         pct: true },
    { id: 'er',   name: '元素充能效率', tiers: [4.53, 5.18, 5.83, 6.48],         pct: true },
    { id: 'cr',   name: '爆擊率',       tiers: [2.72, 3.11, 3.50, 3.89],         pct: true },
    { id: 'cd',   name: '爆擊傷害',     tiers: [5.44, 6.22, 6.99, 7.77],         pct: true },
  ];
  const statById = {};
  for (const s of STATS) {
    s.avg = (s.tiers[0] + s.tiers[1] + s.tiers[2] + s.tiers[3]) / 4;
    statById[s.id] = s;
  }

  const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880];

  // 所有長度 4、總和 k 的非負整數向量
  const msCache = {};
  function multisets(k) {
    if (msCache[k]) return msCache[k];
    const out = [];
    for (let a = 0; a <= k; a++)
      for (let b = 0; a + b <= k; b++)
        for (let c = 0; a + b + c <= k; c++)
          out.push([a, b, c, k - a - b - c]);
    return (msCache[k] = out);
  }

  // 4 類各 1/4 的多項分佈機率
  function multinomP(cnt) {
    let k = 0, p = 1;
    for (const x of cnt) { k += x; p /= FACT[x]; }
    return p * FACT[k] / Math.pow(4, k);
  }

  // 依遊戲顯示精度取整（% 詞條 1 位小數，固定值取整數）
  function displayRound(stat, v) {
    return stat.pct ? Math.round(v * 10 + 1e-9) / 10 : Math.round(v + 1e-9);
  }

  /* ---------- 由目前數值推算命中次數與初始檔位 ---------- */

  // 某詞條目前數值可能由哪些「k 次命中 + 檔位組合」構成
  function decompose(stat, value, maxK) {
    const out = [];
    const tol = (stat.pct ? 0.05 : 0.5) + 0.006 * maxK; // 表中單次值已四捨五入，留一點誤差
    for (let k = 1; k <= maxK; k++) {
      for (const c of multisets(k)) {
        let sum = 0;
        for (let t = 0; t < 4; t++) sum += c[t] * stat.tiers[t];
        if (Math.abs(sum - value) <= tol) out.push({ k, counts: c, sum });
      }
    }
    return out;
  }

  /**
   * 由目前數值推算「初始值」的機率分佈（貝氏後驗，不是單一猜測）。
   *
   * subs: [{stat:id, value:number|null}]，initCount: 3|4
   * 模型：+20 時每個詞條共命中 k_i 次（初始 1 次＋強化 k_i−1 次）。
   *   強化次數 U（初始四＝5、初始三＝4；初始三的第 4 詞條在 +4 解鎖，那次當作它的初始），
   *   各次等機率落在 4 個詞條 → (k_i−1) 服從多項分佈(U, 1/4)；每次的檔位各 1/4 獨立。
   *   已知目前數值時，P(數值 | k_i) ＝ 所有「k_i 次、總和吻合」的檔位組合機率總和；
   *   初始那一次是這 k_i 次中的任一次（等機率），所以初始檔位 t 的權重是「組合中 t 的個數 ÷ k_i」。
   *   四個詞條一起算（總命中數必須是 4+U），得到四個初始檔位的聯合分佈。
   * 目前數值高，可能是初始高，也可能是之前強化運氣好；重塑只保留初始值，
   * 所以要用整個分佈的期望，而不是只取一個值。
   *
   * 回傳：
   *   subs[i]: { known, empty, kP:{k:機率}, ks:[...], tierP:[4], tiers:[...], auto:初始期望值 }
   *   joint: [{ p, t:[4 個初始檔位] }]（已正規化）
   *   ok：數值彼此是否吻合（總命中數對得上）；不吻合時改成各詞條分開推算
   */
  function infer(subs, initCount) {
    const U = initCount === 3 ? 4 : 5;
    const totalRolls = 4 + U; // 4詞條：4+5=9；3詞條：3+1(解鎖)+4=8
    const maxK = U + 1;
    const flat = () => { const tab = {}; for (let k = 1; k <= maxK; k++) tab[k] = { L: 1, q: [0.25, 0.25, 0.25, 0.25] }; return tab; };
    // per[i].tab[k] = { L: P(數值|k), q:[4] = P(數值, 初始檔位=t | k) }
    const per = subs.map(s => {
      const st = statById[s.stat];
      if (s.value == null || !isFinite(s.value) || s.value <= 0) return { tab: flat(), empty: true, bad: false };
      const dec = decompose(st, s.value, maxK);
      if (!dec.length) return { tab: flat(), empty: false, bad: true };
      const tab = {};
      for (let k = 1; k <= maxK; k++) tab[k] = { L: 0, q: [0, 0, 0, 0] };
      for (const d of dec) {
        const w = multinomP(d.counts);       // 這組檔位（不計順序）出現的機率
        const e = tab[d.k];
        e.L += w;
        for (let t = 0; t < 4; t++) e.q[t] += w * d.counts[t] / d.k;
      }
      return { tab, empty: false, bad: false };
    });
    const addJoint = (J, qs, L) => {
      for (let a = 0; a < 4; a++) { if (!qs[0][a]) continue;
        for (let b = 0; b < 4; b++) { if (!qs[1][b]) continue;
          for (let c = 0; c < 4; c++) { if (!qs[2][c]) continue;
            for (let d = 0; d < 4; d++) { if (!qs[3][d]) continue;
              const key = a * 64 + b * 16 + c * 4 + d;
              J.set(key, (J.get(key) || 0) + L * qs[0][a] * qs[1][b] * qs[2][c] * qs[3][d]);
            } } } }
    };

    function solveJoint() {
      const J = new Map(), kP = subs.map(() => ({}));
      let Z = 0;
      for (const h of multisets(U)) {
        const ks = h.map(x => x + 1);
        let L = multinomP(h);
        for (let i = 0; i < 4; i++) L *= per[i].tab[ks[i]].L;
        if (!(L > 0)) continue;
        Z += L;
        for (let i = 0; i < 4; i++) kP[i][ks[i]] = (kP[i][ks[i]] || 0) + L;
        // k 固定時，四個詞條的初始檔位彼此獨立
        addJoint(J, ks.map((k, i) => { const e = per[i].tab[k]; return e.q.map(x => x / e.L); }), L);
      }
      for (const m of kP) for (const k in m) m[k] /= Z;
      return { J, kP, Z };
    }
    function solveSeparate() {
      // 各詞條分開：k−1 的邊際分佈是二項(U, 1/4)
      const bin = k => FACT[U] / FACT[k - 1] / FACT[U - k + 1] * Math.pow(0.25, k - 1) * Math.pow(0.75, U - k + 1);
      const kP = subs.map(() => ({}));
      const qs = per.map((pi, i) => {
        const q = [0, 0, 0, 0]; let z = 0;
        for (let k = 1; k <= maxK; k++) {
          const wk = bin(k) * pi.tab[k].L;
          if (!(wk > 0)) continue;
          z += wk; kP[i][k] = wk;
          for (let t = 0; t < 4; t++) q[t] += bin(k) * pi.tab[k].q[t];
        }
        for (const k in kP[i]) kP[i][k] /= z;
        return q.map(x => x / z);
      });
      const J = new Map();
      addJoint(J, qs, 1);
      return { J, kP, Z: 1 };
    }

    const allKnown = per.every(x => !x.empty && !x.bad);
    let r = solveJoint(), ok = true;
    if (!(r.Z > 0)) { ok = false; r = solveSeparate(); }
    let tot = 0;
    for (const v of r.J.values()) tot += v;
    const joint = [];
    const tierP = subs.map(() => [0, 0, 0, 0]);
    for (const [key, v] of r.J) {
      const p = v / tot;
      if (p < 1e-12) continue;
      const t = [key >> 6, (key >> 4) & 3, (key >> 2) & 3, key & 3];
      joint.push({ p, t });
      for (let i = 0; i < 4; i++) tierP[i][t[i]] += p;
    }
    const res = subs.map((s, i) => {
      const st = statById[s.stat];
      const tp = tierP[i];
      return {
        known: !per[i].empty && !per[i].bad,
        empty: per[i].empty,
        kP: r.kP[i],
        ks: Object.keys(r.kP[i]).map(Number).filter(k => r.kP[i][k] > 1e-9).sort((a, b) => a - b),
        tierP: tp,
        tiers: [0, 1, 2, 3].filter(t => tp[t] > 1e-9),
        auto: tp.reduce((a, p, t) => a + p * st.tiers[t], 0),
      };
    });
    return { subs: res, joint, ok, allKnown, totalRolls };
  }

  /**
   * 把推算出的初始檔位聯合分佈轉成 compute() 用的 { initDist:[{ p, init:[4] }], initFold:[4 個 bool] }。
   * fixed[i]：使用者手動指定的檔位（0～3）或 null。指定的詞條以指定值為準，
   * 其他詞條依指定的檔位重新條件化（指定的組合在推算中不可能時，就不做條件化）。
   * 沒填數值（或數值無法組成）的詞條，初始檔位各 1/4 且和其他詞條無關，
   * 等於「多一次命中、初始為 0」，交給 compute() 直接併進強化分佈（initFold），不必逐一列舉。
   */
  function initDistFrom(inf, subs, fixed) {
    const stats = subs.map(s => statById[s.stat]);
    const fold = inf.subs.map((r, i) => !r.known && fixed[i] == null);
    let rows = inf.joint.filter(j => fixed.every((f, i) => f == null || j.t[i] === f));
    if (!rows.length) rows = inf.joint;
    const z = rows.reduce((a, j) => a + j.p, 0);
    const m = new Map();
    for (const j of rows) {
      const key = j.t.map((x, i) => fold[i] ? 'f' : fixed[i] == null ? x : fixed[i]).join(',');
      m.set(key, (m.get(key) || 0) + j.p / z);
    }
    return {
      initFold: fold,
      initDist: [...m].map(([key, p]) => ({ p, init: key.split(',').map((x, i) => x === 'f' ? 0 : stats[i].tiers[+x]) })),
    };
  }

  /* ---------- 強化命中分佈（含保底調整） ---------- */

  function hitDist(U, pair, G) {
    const map = new Map();
    const add = (h, p, trig) => {
      const key = h.join(',');
      const e = map.get(key);
      if (e) { e.p += p; e.pTrig += trig; } else map.set(key, { h, p, pTrig: trig });
    };
    const un = pair ? [0, 1, 2, 3].filter(i => i !== pair[0] && i !== pair[1]) : [];
    function adjust(h, d, p) {
      if (d === 0) { add(h, p, p); return; }
      let T = 0;
      for (const u of un) T += h[u];
      for (const u of un) {
        if (!h[u]) continue;
        for (const c of pair) {
          const h2 = h.slice(); h2[u]--; h2[c]++;
          adjust(h2, d - 1, p * h[u] / T / 2);
        }
      }
    }
    for (const h of multisets(U)) {
      const p = multinomP(h);
      if (!pair) { add(h, p, 0); continue; }
      const s = h[pair[0]] + h[pair[1]];
      if (s >= G) add(h, p, 0); else adjust(h, G - s, p);
    }
    return [...map.values()];
  }

  // 某詞條命中 k 次時，各檔位組合 {p, add(增加的數值)}
  const tdCache = {};
  const IDLE = [{ p: 1, add: 0 }];
  function tierDist(stat, k) {
    const key = stat.id + ':' + k;
    if (tdCache[key]) return tdCache[key];
    // 總和相同的檔位組合合併（只有總和會影響結果），列舉量少很多
    const m = new Map();
    for (const c of multisets(k)) {
      let add = 0;
      for (let t = 0; t < 4; t++) add += c[t] * stat.tiers[t];
      const kk = Math.round(add * 1e6);
      const e = m.get(kk);
      if (e) e.p += multinomP(c); else m.set(kk, { p: multinomP(c), add });
    }
    return (tdCache[key] = [...m.values()]);
  }

  /* ---------- 保留條件 ---------- */
  // 條件：{type:'hits', subs:[bool×4], min} | {type:'score', min} | {type:'value', sub, min}
  // join: 'and' | 'or'（第一個忽略）。「且」優先於「或」。
  // {type:'cap', sub, max}：收益上限，不是判定條件（超過上限的數值按上限計分），這裡略過。
  function compileConds(conds, stats) {
    conds = (conds || []).filter(c => c.type !== 'cap');
    if (conds.length === 0) return () => true;
    const groups = [];
    conds.forEach((c, i) => {
      if (i === 0 || c.join === 'or') groups.push([c]); else groups[groups.length - 1].push(c);
    });
    const test = (c, h, vals, score) => {
      if (c.type === 'hits') {
        let n = 0;
        for (let i = 0; i < 4; i++) if (c.subs[i]) n += h[i];
        return n >= c.min;
      }
      if (c.type === 'score') return score >= c.min - 1e-9;
      if (c.type === 'value') return displayRound(stats[c.sub], vals[c.sub]) >= c.min - 1e-9;
      return true;
    };
    return (h, vals, score) => groups.some(g => g.every(c => test(c, h, vals, score)));
  }

  /* ---------- 主計算 ---------- */
  const PAIRS = [[0, 1], [0, 2], [0, 3], [1, 2], [1, 3], [2, 3]];

  /**
   * cfg = {
   *   subs: [{stat:id, init:number, w:number}] ×4,
   *   upgrades: 5|4, guarantee: 2|3|4, conds: [...],
   *   includeBaseline: bool
   * }
   */
  function compute(cfg) {
    const stats = cfg.subs.map(s => statById[s.stat]);
    const w = cfg.subs.map(s => +s.w || 0);
    const unit = stats.map(s => s.avg);
    // 收益上限：該詞條數值超過上限時按上限計分（同一詞條設了多個上限取最小）
    const cap = [Infinity, Infinity, Infinity, Infinity];
    for (const c of cfg.conds || []) {
      if (c.type === 'cap' && c.sub >= 0 && c.sub < 4 && isFinite(+c.max)) cap[c.sub] = Math.min(cap[c.sub], +c.max);
    }
    // 初始值可以是一個分佈（由目前數值推算，見 infer）；沒給就用 subs[i].init 這一組
    let dist = cfg.initDist && cfg.initDist.length ? cfg.initDist : [{ p: 1, init: cfg.subs.map(s => s.init) }];
    // initFold[i]：該詞條初始檔位各 1/4 且獨立 → 當成多命中一次（初始值記 0）
    const fold = cfg.initDist && cfg.initFold ? cfg.initFold : [false, false, false, false];
    const initTerm = (v, i) => fold[i]
      ? stats[i].tiers.reduce((a, x) => a + Math.min(x, cap[i]), 0) / 4
      : Math.min(v, cap[i]);
    const initScore = dist.reduce((acc, d) => acc + d.p * d.init.reduce((a, v, i) => a + w[i] * initTerm(v, i) / unit[i], 0), 0);
    // 收益比例 0、也沒有被「單一詞條數值」條件用到的詞條，數值不影響任何結果：不必列舉
    const usedByCond = new Set((cfg.conds || []).filter(c => c.type === 'value').map(c => +c.sub));
    const idle = w.map((x, i) => x === 0 && !usedByCond.has(i));
    if (idle.some(Boolean) && dist.length > 1) {
      const m = new Map();
      for (const d of dist) {
        const init = d.init.map((v, i) => idle[i] ? 0 : v);
        const key = init.join(',');
        const e = m.get(key);
        if (e) e.p += d.p; else m.set(key, { p: d.p, init });
      }
      dist = [...m.values()];
    }
    const multi = dist.length > 1;
    const cond = compileConds(cfg.conds, stats);
    const pairs = PAIRS.slice();
    if (cfg.includeBaseline) pairs.push(null);

    return pairs.map(pair => {
      const hd = hitDist(cfg.upgrades, pair, cfg.guarantee);
      let P = 0, sSucc = 0, sAll = 0, pTrig = 0;
      const combos = hd.map(({ h, p, pTrig: pt }) => {
        pTrig += pt;
        const lists = h.map((k, i) => idle[i] ? IDLE : tierDist(stats[i], k + (fold[i] ? 1 : 0)));
        const combo = { h, p, pTrig: pt, pSucc: 0, sSucc: 0, sFail: 0, pts: [] };
        const adds = [0, 0, 0, 0], vals = [0, 0, 0, 0];
        const merged = multi ? new Map() : null;   // 多組初始值時，分數相同的點合併，免得點數爆量
        (function rec(i, q) {
          if (i === 4) {
            for (const d of dist) {
              let score = 0;
              for (let j = 0; j < 4; j++) {
                vals[j] = d.init[j] + adds[j];
                score += w[j] * Math.min(vals[j], cap[j]) / unit[j];
              }
              const qq = q * d.p;
              const ok = cond(h, vals, score);
              if (ok) { combo.pSucc += qq; combo.sSucc += qq * score; }
              else combo.sFail += qq * score;
              if (multi) {
                const key = Math.round(score * 1000) * 2 + (ok ? 1 : 0);
                const e = merged.get(key);
                if (e) e[1] += qq; else merged.set(key, [score, qq, ok]);
              } else combo.pts.push([score, qq, ok]);
            }
            return;
          }
          for (const t of lists[i]) {
            adds[i] = t.add;
            rec(i + 1, q * t.p);
          }
        })(0, p);
        if (multi) combo.pts = [...merged.values()];
        P += combo.pSucc; sSucc += combo.sSucc; sAll += combo.sSucc + combo.sFail;
        combo.meanSucc = combo.pSucc > 0 ? combo.sSucc / combo.pSucc : null;
        combo.meanFail = combo.p - combo.pSucc > 1e-15 ? combo.sFail / (combo.p - combo.pSucc) : null;
        return combo;
      });
      return {
        pair,
        P,
        meanSucc: P > 0 ? sSucc / P : null,
        meanAll: sAll,
        pTrig,
        initScore,
        combos,
      };
    });
  }

  const api = { STATS, statById, multisets, multinomP, displayRound, decompose, infer, initDistFrom, hitDist, compute, PAIRS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RE = api;
})(typeof window !== 'undefined' ? window : globalThis);
