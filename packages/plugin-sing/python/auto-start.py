# -*- coding: utf-8 -*-
"""Pick a good start offset: the loudest sustained vocal-ish window.
Usage: auto-start.py <audio> <seconds>   -> prints an integer start second
"""
import sys
import numpy as np
import librosa

path = sys.argv[1]
want = float(sys.argv[2])

y, sr = librosa.load(path, sr=22050, mono=True)
dur = len(y) / sr
hop = int(sr * 0.25)
rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=hop)[0]
t = np.arange(len(rms)) * 0.25

# window length in frames
wf = max(1, int(round(want / 0.25)))
if wf >= len(rms):
    print(0)
    sys.exit(0)

# loudness of each window, biased a little toward the middle of the song
win = np.convolve(rms, np.ones(wf) / wf, mode="valid")
starts = np.arange(len(win)) * 0.25
lo = dur * 0.10
hi = max(lo, dur - want - 1)
mask = (starts >= lo) & (starts <= hi)
if not mask.any():
    mask = np.ones(len(starts), dtype=bool)
center = (dur - want) / 2
bias = 1.0 - 0.15 * np.abs(starts - center) / max(1.0, dur / 2)
score = win * bias
score[~mask] = -1
best = int(round(starts[int(np.argmax(score))]))
print(max(0, best))
