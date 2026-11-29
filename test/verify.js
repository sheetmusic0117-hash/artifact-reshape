// 用 node test/verify.js 執行：核對引擎與獨立計算的結果
const RE = require('../engine.js');
let fail = 0;
const near = (a, b, tol, msg) => {
  const ok = Math.abs(a - b) <= tol;
  if (!ok) fail++;
  console.log((ok ? 'OK  ' : 'FAIL') + ' ' + msg + ': ' + a.toFixed(4) + ' vs ' + b.toFixed(4));
};

// 1) 命中分佈機率總和 = 1，且保底後選中兩詞條合計 ≥ 保底
for (const G of [2, 3, 4]) for (const U of [4, 5]) for (const pair of RE.PAIRS) {
  const hd = RE.hitDist(U, pair, G);
  const s = hd.reduce((a, x) => a + x.p, 0);
  if (Math.abs(s - 1) > 1e-12) { fail++; console.log('FAIL sum', G, U, pair, s); }
  for (const x of hd) if (x.h[pair[0]] + x.h[pair[1]] < G) { fail++; console.log('FAIL guarantee', x.h); }
}
console.log('hitDist 檢查完成');

// 2) 與先前 Python 結果比對：比例 1.2:0:0.5:0、保底 3、12 命中 ≥4
//    初始值設為平均值 → 每次命中期望 +比例，初始收益 = 1.7
function run(w) {
  const subs = ['cr', 'def', 'atkp', 'hp'].map((id, i) => ({ stat: id, init: RE.statById[id].avg, w: w[i] }));
  return RE.compute({ subs, upgrades: 5, guarantee: 3, conds: [{ type: 'hits', subs: [true, true, false, false], min: 4 }] });
}
const init1 = 1.2 + 0.5;
const r1 = run([1.2, 0, 0.5, 0]);
const py1 = { '0,1': [0.1875, 2.7083], '0,2': [0.1875, 3.4870], '0,3': [0.1875, 3.3672], '1,2': [0.1875, 2.0495], '1,3': [0.1875, 1.9297] };
for (const r of r1) {
  const k = r.pair.join(',');
  if (!py1[k]) continue;
  near(r.P, py1[k][0], 1e-4, `[1.2,0,0.5,0] ${k} 成功率`);
  near(r.meanSucc - init1, py1[k][1], 1e-3, `[1.2,0,0.5,0] ${k} 成功平均(扣初始)`);
}
const init2 = 1.2 + 1 + 0.5;
const r2 = run([1.2, 1, 0.5, 0]);
const py2 = { '0,1': 4.7917, '0,2': 4.9714, '0,3': 4.8516, '1,2': 4.7318, '1,3': 4.6120 };
for (const r of r2) {
  const k = r.pair.join(',');
  if (py2[k] == null) continue;
  near(r.meanSucc - init2, py2[k], 1e-3, `[1.2,1,0.5,0] ${k} 成功平均(扣初始)`);
}

// 3) 推算：爆擊率 3.5+3.89+2.72 = 10.11 → 顯示 10.1，應推得 3 次命中
const inf = RE.infer([
  { stat: 'cr', value: 10.1 }, { stat: 'cd', value: 7.0 }, { stat: 'atkp', value: 9.9 }, { stat: 'def', value: 46 },
], 4);
console.log('推算:', JSON.stringify(inf.subs.map(s => ({ ks: s.ks, tiers: s.tiers, auto: +s.auto.toFixed(3) }))), 'ok=', inf.ok);

// 4) 初始值後驗：和獨立窮舉（每個 k 向量 × 每種有順序的檔位序列，第一個是初始）比對
{
  const ids = ['cr', 'cd', 'atkp', 'em'];
  const st = ids.map(i => RE.statById[i]);
  const cases = [[4, [10.1, 19.4, 4.1, 42]], [4, [7.4, 6.2, 14.6, 68]], [4, [5.8, 17.9, 11.7, 37]],
                 [3, [3.5, 21, 4.1, 61]], [3, [6.6, 14, 15.7, 16]], [4, [10.1, null, 4.1, null]]];
  let worst = 0;
  for (const [initCount, target] of cases) {
    const U = initCount === 4 ? 5 : 4;
    const tol = i => (st[i].pct ? 0.05 : 0.5) + 0.006 * (U + 1);
    const per = st.map((s, i) => { const o = {}; for (let k = 1; k <= U + 1; k++) { const q = [0, 0, 0, 0]; let L = 0; const n = 4 ** k;
      for (let c = 0; c < n; c++) { let x = c, sum = 0; const first = x % 4;
        for (let j = 0; j < k; j++) { sum += s.tiers[x % 4]; x = Math.floor(x / 4); }
        if (target[i] == null || Math.abs(sum - target[i]) <= tol(i)) { L += 1 / n; q[first] += 1 / n; } }
      o[k] = { L, q }; } return o; });
    const post = ids.map(() => [0, 0, 0, 0]); let Z = 0;
    for (const h of RE.multisets(U)) {
      const ks = h.map(x => x + 1), pk = RE.multinomP(h);
      let L = pk; for (let i = 0; i < 4; i++) L *= per[i][ks[i]].L;
      if (!L) continue; Z += L;
      for (let i = 0; i < 4; i++) { let o = pk; for (let j = 0; j < 4; j++) if (j !== i) o *= per[j][ks[j]].L;
        for (let t = 0; t < 4; t++) post[i][t] += o * per[i][ks[i]].q[t]; }
    }
    const inf = RE.infer(ids.map((stat, i) => ({ stat, value: target[i] })), initCount);
    for (let i = 0; i < 4; i++) for (let t = 0; t < 4; t++) worst = Math.max(worst, Math.abs(post[i][t] / Z - inf.subs[i].tierP[t]));
  }
  near(worst, 0, 1e-9, '初始檔位後驗 vs 窮舉（最大差）');
}

// 5) 沒填的詞條併入強化分佈（initFold），結果要和逐一列舉初始組合完全相同
{
  const ids = ['cr', 'cd', 'atkp', 'em'];
  const subs = ids.map((stat, i) => ({ stat, value: [10.1, null, 4.1, null][i], w: [1, 1, 0.8, 0.5][i] }));
  const inf = RE.infer(subs, 4);
  const base = { subs: subs.map((s, i) => ({ stat: s.stat, w: s.w, init: inf.subs[i].auto })), upgrades: 5, guarantee: 3,
                 conds: [{ type: 'score', min: 6.5 }, { type: 'value', sub: 0, min: 12, join: 'and' }], includeBaseline: true };
  const a = RE.compute({ ...base, ...RE.initDistFrom(inf, subs, ids.map(() => null)) });
  const b = RE.compute({ ...base, initDist: inf.joint.map(j => ({ p: j.p, init: j.t.map((t, i) => RE.statById[ids[i]].tiers[t]) })) });
  let d = 0;
  a.forEach((r, i) => { for (const k of ['P', 'meanAll', 'initScore']) d = Math.max(d, Math.abs(r[k] - b[i][k])); });
  near(d, 0, 1e-9, '併入 vs 逐一列舉（最大差）');
}

console.log(fail ? `\n${fail} 項失敗` : '\n全部通過');
process.exit(fail ? 1 : 0);
