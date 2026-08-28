/* mulberry32 + Box-Muller. Mirrored exactly by tools/prng_ref.py so the
   portfolio generated in the browser is identical to the one the Python
   reference verifies. Do not "improve" either side alone. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), 1 | a) >>> 0;
    t = (t + (Math.imul(t ^ (t >>> 7), 61 | t) >>> 0)) >>> 0 ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeNormal(rnd) {
  let spare = null;
  return function () {
    if (spare !== null) { const s = spare; spare = null; return s; }
    const u1 = rnd() || 1e-12, u2 = rnd();
    const r = Math.sqrt(-2 * Math.log(u1));
    spare = r * Math.sin(2 * Math.PI * u2);
    return r * Math.cos(2 * Math.PI * u2);
  };
}
