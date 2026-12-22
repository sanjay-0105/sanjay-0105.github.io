// Hyman's method – doubly constrained gravity model calibration engine.
// Pure functions, no DOM. Works in browser (window.GravityEngine) and node (module.exports).
(function (root) {
  function sum(a) { return a.reduce((s, x) => s + x, 0); }

  function distribution(T, c, n) {
    const m = new Map();
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const k = Number(c[i][j]).toFixed(3);
      m.set(k, (m.get(k) || 0) + T[i][j]);
    }
    return [...m.entries()].map(([k, v]) => ({ cost: Number(k), trips: v })).sort((a, b) => a.cost - b.cost);
  }

  function meanCost(T, c, n) {
    let num = 0, den = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { num += T[i][j] * c[i][j]; den += T[i][j]; }
    return { num, den, mean: den ? num / den : NaN };
  }

  /**
   * opts: { nIter, passes (balancing passes per iteration, 1 = A,B,A as in the usual hand calculation),
   *         rule: 'sheet' (β = 1/C_est) | 'hyman' (ratio, then secant) }
   */
  function calibrate(Tobs, c, opts) {
    const n = Tobs.length;
    const nIter = opts.nIter || 1, passes = opts.passes || 1, rule = opts.rule || 'sheet';
    const O = Tobs.map(sum);
    const D = Array.from({ length: n }, (_, j) => sum(Tobs.map(r => r[j])));
    const total = sum(O);
    const obsDist = distribution(Tobs, c, n);
    const cobs = meanCost(Tobs, c, n);
    const beta0 = 1 / cobs.mean;
    const out = { n, O, D, total, obsDist, cobs, beta0, iterations: [] };

    let beta = beta0, prev = null;
    for (let it = 0; it < nIter; it++) {
      const f = c.map(r => r.map(x => Math.exp(-beta * x)));
      let B = Array(n).fill(1), A = Array(n).fill(1);
      const stages = [];
      const calcA = () => A.map((_, i) => 1 / sum(f[i].map((fij, j) => B[j] * D[j] * fij)));
      const calcB = () => B.map((_, j) => 1 / sum(f.map((row, i) => A[i] * O[i] * row[j])));
      // initial A with B = 1
      A = calcA(); stages.push({ label: 'A with B = 1', A: A.slice(), B: B.slice() });
      for (let p = 0; p < passes; p++) {
        B = calcB(); stages.push({ label: 'B from A', A: A.slice(), B: B.slice() });
        A = calcA(); stages.push({ label: 'A from updated B', A: A.slice(), B: B.slice() });
      }
      const Tm = f.map((row, i) => row.map((fij, j) => A[i] * O[i] * B[j] * D[j] * fij));
      const rowSum = Tm.map(sum), colSum = B.map((_, j) => sum(Tm.map(r => r[j])));
      const estDist = distribution(Tm, c, n);
      const cest = meanCost(Tm, c, n);
      const diff = cobs.mean - cest.mean;
      let next;
      if (rule === 'sheet') next = 1 / cest.mean;
      else if (!prev) next = beta * cest.mean / cobs.mean;
      else {
        const dc = cest.mean - prev.c;
        next = Math.abs(dc) < 1e-12 ? beta : beta + (cobs.mean - cest.mean) * (beta - prev.beta) / dc;
      }
      out.iterations.push({ it: it + 1, beta, f, stages, A, B, Tm, rowSum, colSum, estDist, cest, diff, nextBeta: next });
      prev = { beta, c: cest.mean };
      beta = next;
    }
    return out;
  }

  const api = { calibrate, distribution, meanCost };
  if (typeof module !== 'undefined') module.exports = api; else root.GravityEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
