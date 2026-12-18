/** Small helpers that reproduce Python behaviour the original engine relied on. */

/** 57250 -> "57,250" (Python's f"{n:,}") */
export const comma = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** Python's f"{x:g}" for the values used here: 1.5 -> "1.5", 1.0 -> "1", 2000000 -> "2e+06" */
export function g(x) {
  if (x === 0) return "0";
  const exp = Math.floor(Math.log10(Math.abs(x)));
  const p = Number(x).toPrecision(6);
  if (exp < -4 || exp >= 6) {
    const [m, e] = Number(p).toExponential().split("e");
    return `${m}e${e[0]}${e.slice(1).padStart(2, "0")}`;
  }
  return String(Number(p));
}

/** Longest common block, earliest in a then earliest in b, like difflib.find_longest_match without autojunk. */
function longestMatch(a, b, alo, ahi, blo, bhi) {
  let bi = alo, bj = blo, size = 0;
  let prev = new Map();
  for (let i = alo; i < ahi; i++) {
    const cur = new Map();
    for (let j = blo; j < bhi; j++) {
      if (a[i] !== b[j]) continue;
      const k = (prev.get(j - 1) || 0) + 1;
      cur.set(j, k);
      if (k > size) { bi = i - k + 1; bj = j - k + 1; size = k; }
    }
    prev = cur;
  }
  return [bi, bj, size];
}

/** difflib.SequenceMatcher(None, a, b, autojunk=False).ratio(). Argument order matters, as in Python. */
export function ratio(a, b) {
  const total = a.length + b.length;
  if (!total) return 1;
  let matched = 0;
  const queue = [[0, a.length, 0, b.length]];
  while (queue.length) {
    const [alo, ahi, blo, bhi] = queue.pop();
    const [i, j, k] = longestMatch(a, b, alo, ahi, blo, bhi);
    if (!k) continue;
    matched += k;
    if (alo < i && blo < j) queue.push([alo, i, blo, j]);
    if (i + k < ahi && j + k < bhi) queue.push([i + k, ahi, j + k, bhi]);
  }
  return (2 * matched) / total;
}
