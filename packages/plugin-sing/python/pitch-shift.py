"""决定「这首歌该升/降几个半音」的基频分析脚本。

为什么不是简单的男/女声二分：
    RVC 只换音色，不改音高。输入落在模型没唱过的音区，音色会发闷/发糊。
    所以依据是「离模型舒适音域有多远」，不是「原唱是男是女」。
    男高音唱到 190~240Hz 很常见（陈奕迅《十年》主歌中式 193Hz、副歌 234Hz），
    按 180Hz 一刀切会把它误判成女声。

四个关键常数（都是对方实测出来的，别随手改）：
    TARGET_F0 = 310   训练素材「唱歌」中位音高。取 266（说话那一档）会少升 3 个半音，
                      人声落到模型没怎么唱过的低音区，中频能量明显偏低。
    PITCH_FMAX = 1300 基频检测上限。写死 500 会把女高音的高音折成低八度，
                      中位读数掉一半，变调方向直接反了（《左手指月》实测 1240Hz）。
    PITCH_CEILING = 780  模型能稳稳唱到的最高音（≈G5）。用它再限一次，
                      免得只盯中位数、把最高的几句顶出模型音域（超了就是破音）。
    MIN_SHIFT = 4     差距小于 4 个半音就不搬：为了 1~3 个半音改整首歌的调不值得。

用法：
    python pitch-shift.py <人声干声 wav>
输出（一行 JSON）：
    {"shift": +6, "hz": 213.6, "p95": 309.3, "zone": "中音区", "target": 310}
"""

from __future__ import annotations

import json
import os
import sys

import librosa
import numpy as np
import soundfile as sf

TARGET_F0 = float(os.environ.get("SING_TARGET_F0", "310"))
MIN_SHIFT = int(os.environ.get("SING_MIN_SHIFT", "4"))
PITCH_FMAX = float(os.environ.get("SING_PITCH_FMAX", "1300"))
PITCH_CEILING = float(os.environ.get("SING_PITCH_CEILING_HZ", "780"))
PITCH_DOWN_MAX = int(os.environ.get("SING_PITCH_DOWN_MAX", "8"))
PITCH_UP_MAX = int(os.environ.get("SING_PITCH_UP_MAX", "8"))


def pyin_stats(y16: np.ndarray, fmax: float) -> tuple[float, float, int]:
    f0, _, _ = librosa.pyin(
        y16, fmin=65, fmax=fmax, sr=16000,
        frame_length=1024, hop_length=256, fill_na=np.nan,
    )
    mask = np.isfinite(f0)
    if mask.sum() < 10:
        return 0.0, 0.0, int(mask.sum())
    v = f0[mask]
    return float(np.median(v)), float(np.percentile(v, 95)), int(mask.sum())


def f0_info(y16: np.ndarray) -> tuple[float, float]:
    """中位基频 + p95，带低音歌的八度纠错。

    pyin 在低音歌上偶尔把男声锁到二次谐波（读高一倍）。只在**低音**（中位 < 400Hz）
    时才和 260Hz 窄带读数对一次，确认是真高八度才采用——高音歌本来就在高频，
    再去做这种比较只会把它按回低八度。
    """
    hi_med, hi_95, _ = pyin_stats(y16, PITCH_FMAX)
    if hi_med <= 0:
        return 0.0, 0.0
    if hi_med < 400:
        lo_med, lo_95, _n = pyin_stats(y16, 260)
        if lo_med > 0 and 1.75 <= hi_med / lo_med <= 2.25:
            spec = np.abs(librosa.stft(y16, n_fft=2048, hop_length=512)).mean(axis=1)
            freqs = librosa.fft_frequencies(sr=16000, n_fft=2048)

            def band(f: float) -> float:
                m = (freqs >= f * 0.94) & (freqs <= f * 1.06)
                return float(spec[m].mean()) if m.any() else 0.0

            if band(lo_med) >= 0.25 * band(hi_med):
                return lo_med, lo_95
    return hi_med, hi_95


def decide(path: str) -> dict:
    y, sr = sf.read(path, always_2d=True, dtype="float32")
    y = y.mean(axis=1)
    if sr != 16000:
        y16 = librosa.resample(y, orig_sr=sr, target_sr=16000)
    else:
        y16 = y

    f0_med, f0_high = f0_info(y16)
    if f0_med <= 0:
        return {"shift": 0, "hz": 0.0, "p95": 0.0, "zone": "未测出", "target": TARGET_F0}

    semis = 12 * np.log2(TARGET_F0 / f0_med)
    # 用「最高的那批音」再压一次：只盯中位数会把最高的几句顶出模型音域，
    # 表现就是某一句突然劈掉/唱不上去。天花板最多把整首往下拉 3 个半音。
    if PITCH_CEILING > 0 and f0_high > 0:
        ceiling_semis = 12 * np.log2(PITCH_CEILING / f0_high)
        semis = max(semis - 3.0, min(semis, ceiling_semis))
    semis = float(np.clip(semis, -PITCH_DOWN_MAX, PITCH_UP_MAX))
    shift = int(round(semis))
    if abs(shift) < MIN_SHIFT:
        shift = 0

    if f0_med < 170:
        zone = "低音区"
    elif f0_med < 250:
        zone = "中音区"
    else:
        zone = "高音区"

    return {
        "shift": shift,
        "hz": round(f0_med, 1),
        "p95": round(f0_high, 1),
        "zone": zone,
        "target": TARGET_F0,
        "raw_semis": round(semis, 2),
    }


def main() -> int:
    if len(sys.argv) < 2:
        print("用法: python pitch-shift.py <人声 wav>", file=sys.stderr)
        return 2
    try:
        print(json.dumps(decide(sys.argv[1]), ensure_ascii=False), flush=True)
        return 0
    except Exception as exc:
        print(json.dumps({"error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=False), flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
