"""mulberry32 + Box-Muller, written to match assets/js/rng.js exactly.

The app runs in JS but the maths is verified in Python, so both sides have to
generate the SAME portfolio from the same seed. numpy's Generator cannot be
reproduced in the browser, so we define a small portable PRNG instead and hold
both implementations to it.
"""
M32 = 0xFFFFFFFF

def mulberry32(seed):
    a = seed & M32
    def rnd():
        nonlocal a
        a = (a + 0x6D2B79F5) & M32
        t = a
        t = (t ^ (t >> 15)) * (1 | a) & M32
        t = (t + ((t ^ (t >> 7)) * (61 | t) & M32)) & M32 ^ t
        return ((t ^ (t >> 14)) & M32) / 4294967296.0
    return rnd

def normals(rnd):
    """Box-Muller, one pair at a time."""
    while True:
        u1 = rnd() or 1e-12
        u2 = rnd()
        import math
        r = math.sqrt(-2.0 * math.log(u1))
        yield r * math.cos(2 * math.pi * u2)
        yield r * math.sin(2 * math.pi * u2)

if __name__ == '__main__':
    r = mulberry32(42)
    print('uniform:', [round(r(), 10) for _ in range(6)])
    g = normals(mulberry32(42))
    print('normal :', [round(next(g), 10) for _ in range(6)])
