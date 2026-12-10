"""
Makes Local Rummy's table music and the crisper card sounds from scratch (no samples),
so every sound we ship is our own and free to use.

  python3 scripts/make-sounds.py      (run from mobile-app/)

Writes assets/sounds/card.wav, assets/sounds/pick.wav and assets/sounds/music.m4a (needs ffmpeg).
"""
import subprocess
import wave
from pathlib import Path

import numpy as np

SR = 44100
OUT = Path(__file__).resolve().parent.parent / 'assets' / 'sounds'
rng = np.random.default_rng(7)


def save_wav(name, x, peak_db=-1.5):
    x = x / (np.max(np.abs(x)) + 1e-9) * 10 ** (peak_db / 20)
    with wave.open(str(OUT / name), 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((x * 32767).astype('<i2').tobytes())


def one_pole_lp(x, cutoff):
    a = np.exp(-2 * np.pi * cutoff / SR)
    y = np.empty_like(x)
    acc = 0.0
    for i, v in enumerate(x):
        acc = (1 - a) * v + a * acc
        y[i] = acc
    return y


def band(x, lo, hi):
    return one_pole_lp(x, hi) - one_pole_lp(x, lo)


# ---------- card sounds ----------
def snap(length=0.075, lo=1800, hi=9000, body_hz=210, body=0.55, decay=0.014):
    n = int(SR * length)
    t = np.arange(n) / SR
    env = np.minimum(t / 0.0012, 1) * np.exp(-t / decay)
    crack = band(rng.standard_normal(n), lo, hi) * env
    thock = np.sin(2 * np.pi * body_hz * t * (1 - 0.35 * t / length)) * np.exp(-t / 0.018) * body
    x = crack * 2.2 + thock
    return np.tanh(x * 1.8)  # a little saturation makes it punchier on phone speakers


def swish(length=0.16):
    n = int(SR * length)
    t = np.arange(n) / SR
    env = np.sin(np.pi * np.minimum(t / length, 1)) ** 2
    return band(rng.standard_normal(n), 900, 5200) * env * 0.5


# thrown card: short slide then a clear snap on the table
throw = np.concatenate([swish(0.07) * 0.6, snap()])
save_wav('card.wav', throw, -1.0)
# picked card: lighter, quicker flick
save_wav('pick.wav', np.concatenate([swish(0.05) * 0.5, snap(0.05, 2500, 10000, 300, 0.3, 0.009)]), -3.0)


# ---------- table music ----------
BPM = 76
BEAT = 60 / BPM
BARS = 16
LEN = BARS * 4 * BEAT  # about 50 s, loops seamlessly
N = int(SR * LEN)
mix = np.zeros(N + SR * 4)


def hz(midi):
    return 440 * 2 ** ((midi - 69) / 12)


def pluck(freq, dur, bright=0.5):
    """Karplus-Strong string: a soft santoor / guitar-like pluck."""
    n = int(SR * dur)
    period = int(SR / freq)
    buf = band(rng.standard_normal(period), 60, 2000 + 5000 * bright)
    out = np.empty(n)
    for i in range(n):
        v = buf[i % period]
        out[i] = v
        buf[i % period] = 0.4965 * (v + buf[(i + 1) % period])
    return out * np.exp(-np.arange(n) / SR / (dur * 0.6))


def pad(freqs, dur):
    n = int(SR * dur)
    t = np.arange(n) / SR
    env = np.minimum(t / 1.2, 1) * np.minimum((dur - t) / 1.2, 1)
    x = np.zeros(n)
    for f in freqs:
        for det in (-0.12, 0.12):
            ph = 2 * np.pi * f * (1 + det / 100) * t + rng.uniform(0, 6)
            x += np.sin(ph) + 0.18 * np.sin(2 * ph) + 0.06 * np.sin(3 * ph)
    return one_pole_lp(x * env, 1400)


def add(x, at, gain):
    i = int(at * SR)
    mix[i:i + len(x)] += x[: len(mix) - i] * gain


# D major, calm: D - Bm - G - A, then G - D - Em - A
prog = [
    [50, 57, 62, 66], [47, 54, 59, 62], [43, 50, 55, 59], [45, 52, 57, 61],
    [43, 50, 55, 59], [50, 57, 62, 66], [52, 59, 64, 67], [45, 52, 57, 61],
]
bar = 4 * BEAT
for b in range(BARS):
    chord = prog[b % len(prog)]
    start = b * bar
    add(pad([hz(m) for m in chord[1:]], bar + 1.0), start, 0.10)
    add(pluck(hz(chord[0] - 12), 3.0, 0.2), start, 0.55)              # soft bass on beat 1
    add(pluck(hz(chord[0] - 12), 2.0, 0.2), start + 2 * BEAT, 0.35)   # and beat 3
    # gentle arpeggio in eighths, a little different in the second half
    notes = [chord[1], chord[2], chord[3], chord[2] + 12 if b >= 8 else chord[2]] * 2
    for k, m in enumerate(notes):
        if b >= 8 and k in (3, 7):
            m = chord[3] + 12 - (2 if k == 7 else 0)
        add(pluck(hz(m + 12), 1.6, 0.6), start + k * BEAT / 2, 0.30 if k % 2 == 0 else 0.22)
    # a small melody every other bar (D major pentatonic)
    if b % 2 == 1:
        mel = [74, 76, 78, 81, 83, 81, 78, 76]
        for k in range(3):
            add(pluck(hz(mel[(b + k * 2) % len(mel)] + 12), 1.4, 0.8), start + (k * 1.5) * BEAT, 0.16)

# wrap the tail onto the start so the loop has no seam
tail = mix[N:]
mix[: len(tail)] += tail
mix = mix[:N]
# light room reverb
for d, g in ((0.031, 0.32), (0.047, 0.26), (0.073, 0.2), (0.11, 0.14)):
    k = int(d * SR)
    mix += np.roll(mix, k) * g
mix = mix / np.max(np.abs(mix)) * 0.8

tmp = OUT / '_music.wav'
save_wav('_music.wav', mix, -3.0)
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(tmp), '-ac', '1', '-c:a', 'aac', '-b:a', '64k', str(OUT / 'music.m4a')], check=True)
tmp.unlink()
print('done', round(LEN, 1), 's of music')
