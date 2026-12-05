"""翻唱母带链：人声激励 → 压缩/混响 → 与伴奏混合 → 临场感高架 → -14 LUFS。

基于实测声学参数设计：
  · 激励源 3 kHz + 高架 2.5 kHz（中文辅音能量在 2-4k，原来写 7k/9.5k 等于空房间点灯）
  · 混音上再补一道 +5.5 dB / 2.5 kHz 线性高架（只补人声会被伴奏低频稀释）
  · 压缩阈值 -18 dB / attack 8ms / release 120ms，混响 room 0.15 / damping 0.7
  · 最后两遍式 -14 LUFS + 峰值 0.95 夹紧

用法（mcp-sing.js 在混音那一步调它）：
    python master.py <RVC 人声> <伴奏> <输出 mp3> <变调半音> [--analysis <原始干声>] [--reverb 0.3]
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tempfile
import warnings
from dataclasses import dataclass, asdict
from pathlib import Path

import librosa
import numpy as np
import pyloudnorm as pyln
import soundfile as sf
from pedalboard import (Compressor, HighpassFilter, HighShelfFilter, LowpassFilter,
                        PeakFilter, Pedalboard, Reverb)
from scipy.ndimage import uniform_filter1d

warnings.filterwarnings("ignore")

BASE = Path(__file__).resolve().parent


def _resolve_ffmpeg() -> str:
    """找 ffmpeg：环境变量 → qq-bridge/video/bin → PATH。"""
    env = os.environ.get("SING_FFMPEG")
    if env and Path(env).is_file():
        return env
    exe = "ffmpeg.exe" if os.name == "nt" else "ffmpeg"
    for cand in (BASE.parent / "video" / "bin" / exe, BASE / "bin" / exe, BASE / exe):
        if cand.is_file():
            return str(cand)
    return shutil.which("ffmpeg") or exe


FFMPEG = Path(_resolve_ffmpeg())

# 训练素材的实测音域：说话中位 266 Hz，唱歌中位 310 Hz。
# 翻唱要对齐的是"唱歌"那一档，所以锚点取 310；取 266 会少升 3 个半音，
# 人声落在模型没怎么唱过的低音区，中频段能量会明显偏低。
TARGET_F0 = 310.0

# 变调幅度小于这个值就不动：为了 1~3 个半音改整首歌的调不值得。
MIN_SHIFT = 4

# 基频检测的上限。**这个值设小了会出大事**：
# 原来写死 500 Hz，而《左手指月》最高音实测 1240 Hz —— 检测器把高音折成低八度，
# 整首中位数读成 215 Hz（真值 467），于是"以为这首歌很低"往上推 +6，
# 正好把本来就唱不上去的高音推得更高，53 秒处必爆。
# pyin 能覆盖到 C7 左右，1300 够用。
PITCH_FMAX = float(os.environ.get("RVC_PITCH_FMAX", "1300"))

# 模型能稳稳唱到的最高音。用它再限一次变调，免得只盯着中位数、
# 结果把最高的几句顶出模型音域（RVC 只换音色不改音高，超出就是破音/掉音）。
# 780 Hz ≈ G5，实测 8 GB 卡上这个音域最稳；调不准就改这个环境变量。
PITCH_CEILING = float(os.environ.get("RVC_PITCH_CEILING_HZ", "780"))

# 允许往下压多少（半音）。降调会把伴奏一起降，所以整首还是在调上的；
# 以前"只升不降"的结论是在**检测上限还是 500** 的前提下得出的，读数本身就错了。
PITCH_DOWN_MAX = int(os.environ.get("RVC_PITCH_DOWN_MAX", "8"))

# 混音临场感高架：中文辅音（s/sh/x/c/q/ch/z/zh/j）的能量集中在 2-4 kHz，
# 而实测混音里这一段只占 2-4%。+5.5 dB / 2.5 kHz 能把「2-8k / 0-1k」
# 从 5.6% 抬到 13.7%，与用户试听后选定的第 3 档一致。
# 超过 7 dB 开始出现齿音刺耳（实测 9 dB 到 24%），不要随意加大。
MIX_PRESENCE = "highshelf=g=5.5:f=2500"


@dataclass
class Analysis:
    f0: float
    f0_high: float
    flatness: float
    dynamic_db: float
    duration: float
    zone: str
    pitch_shift: int
    excite_amount: float
    reverb_wet: float
    compress_ratio: float


def _pyin_stats(y16: np.ndarray, fmax: float) -> tuple[float, float, int]:
    """pyin 跑一遍，返回（中位, p95, 有效帧数）。"""
    f0, _, _ = librosa.pyin(
        y16, fmin=65, fmax=fmax, sr=16000,
        frame_length=1024, hop_length=256, fill_na=np.nan,
    )
    mask = np.isfinite(f0)
    if mask.sum() < 10:
        return 0.0, 0.0, int(mask.sum())
    values = f0[mask]
    return (
        float(np.median(values)),
        float(np.percentile(values, 95)),
        int(mask.sum()),
    )


def _f0_info(y16: np.ndarray) -> tuple[float, float]:
    """测人声的中位基频和 p95（高处那批音）。

    fmax 必须开到 PITCH_FMAX（默认 1300）：写死 500 的版本会把女高音的高音
    折成低八度、中位读数直接掉一半，变调方向就全反了。

    八度纠错只在**低音歌**上做（中位 < 400 Hz）：那种情况下 pyin 偶尔会把
    男声锁到二次谐波上，读高一倍；高音歌本来就该在高频，再去和 260 Hz 的
    窄带读数比只会把它按回低八度。
    """
    hi_med, hi_95, _n_hi = _pyin_stats(y16, PITCH_FMAX)
    if hi_med <= 0:
        return 0.0, 0.0
    if hi_med < 400:
        lo_med, lo_95, n_lo = _pyin_stats(y16, 260)
        if lo_med > 0 and 1.75 <= hi_med / lo_med <= 2.25:
            spec = np.abs(librosa.stft(y16, n_fft=2048, hop_length=512)).mean(axis=1)
            freqs = librosa.fft_frequencies(sr=16000, n_fft=2048)

            def band(f: float) -> float:
                m = (freqs >= f * 0.94) & (freqs <= f * 1.06)
                return float(spec[m].mean()) if m.any() else 0.0

            if band(lo_med) >= 0.25 * band(hi_med):
                return lo_med, lo_95
    return hi_med, hi_95


def analyze(path: Path) -> Analysis:
    y, sr = sf.read(str(path), always_2d=True, dtype="float32")
    y = y.mean(axis=1)
    dur = len(y) / sr
    if sr != 16000:
        y16 = librosa.resample(y, orig_sr=sr, target_sr=16000)
    else:
        y16 = y

    f0_med, f0_high = _f0_info(y16)
    rms = librosa.feature.rms(y=y16, frame_length=1024, hop_length=256)[0]

    S = np.abs(librosa.stft(y16, n_fft=1024, hop_length=256))
    flat = float(np.mean(librosa.feature.spectral_flatness(S=S)))

    loud = rms[rms > np.percentile(rms, 40)]
    rms_db = 20 * np.log10(np.maximum(loud, 1e-9)) if loud.size > 10 else np.array([-60.0])
    dyn = float(np.percentile(rms_db, 95) - np.percentile(rms_db, 10))

    # --- 决策：把音高搬到模型能唱的音域里 ---
    # 不用"男/女声"二分。男高音唱到 190-240 Hz 很常见：陈奕迅《十年》主歌中位 193 Hz、
    # 副歌 234 Hz，按 180 Hz 一刀切会把它误判成女声。真正的依据是"离模型音域有多远"，
    # 因为 RVC 只换音色不改音高，输入落在模型没唱过的音区时音色会发闷。
    #
    # 只往上升，不往下压：
    #   - 降调会把伴奏一起降，整首歌走音
    #   - 实测降 2 之后主歌"有点低了"——低音区模型同样没数据，等于把问题搬到另一头
    #   - 降调还会改音色，掩盖模型本身的高音能力，没法做 A/B
    # 高音问题交给模型自己的音域覆盖（扩充训练）解决，不再用降调兜底。
    #
    # 升调最多一个八度：超过 12 个半音的搬移会把共振峰一起拉高，变成卡通音。
    if f0_med <= 0:
        # 测不出基频（纯音乐/静音），不猜
        zone, pitch = "未测出", 0
    else:
        semis = 12 * np.log2(TARGET_F0 / f0_med)
        # 再用「最高那批音」压一次：只盯中位数会把最高的几句顶出模型音域，
        # 表现就是某一句突然劈掉/唱不上去（《左手指月》53 秒、73 秒那种）。
        if PITCH_CEILING > 0 and f0_high > 0:
            ceiling_semis = 12 * np.log2(PITCH_CEILING / f0_high)
            # 天花板最多把整首往下拉 3 个半音，不然为了一句高音主歌会被压得太低
            semis = max(semis - 3.0, min(semis, ceiling_semis))
        semis = float(np.clip(semis, -PITCH_DOWN_MAX, 8))
        pitch = int(round(semis))
        if abs(pitch) < MIN_SHIFT:
            # 差距太小就不搬，避免为了 1-3 个半音去改整首歌的调
            pitch = 0
        if f0_med < 170:
            zone = "低音区"
        elif f0_med < 250:
            zone = "中音区"
        else:
            zone = "高音区"

    # 平坦度越低，说明气息越少，越需要激励补高频
    if flat < 0.02:
        excite = 0.9
    elif flat < 0.06:
        excite = 0.7
    else:
        excite = 0.45

    # 动态越小说明被压得越狠，混响要少一点避免更糊
    reverb_wet = 0.20 if dyn > 8 else 0.15
    # 动态过大（未处理的原声）需要更强压缩
    ratio = 3.0 if dyn > 12 else (2.5 if dyn > 8 else 2.0)

    return Analysis(
        f0=round(f0_med, 1), f0_high=round(f0_high, 1),
        flatness=round(flat, 5), dynamic_db=round(dyn, 1),
        duration=round(dur, 1), zone=zone, pitch_shift=pitch,
        excite_amount=excite, reverb_wet=reverb_wet, compress_ratio=ratio,
    )


def shift_audio(src: Path, dst: Path, semitones: int, sr: int | None = None) -> None:
    """保持时长地移调（asetrate 改音高+速度，atempo 改回速度）。

    asetrate 的倍率必须基于输入文件的真实采样率，写死 44100 会让
    非 44.1k 的伴奏移错音程。
    """
    if semitones == 0:
        subprocess.run([str(FFMPEG), "-y", "-loglevel", "error", "-i", str(src),
                        "-ar", "44100", str(dst)], check=True)
        return
    if sr is None:
        sr = int(sf.info(str(src)).samplerate)
    r = 2 ** (semitones / 12)
    af = f"asetrate={sr}*{r:.6f},atempo={1 / r:.6f},aresample=44100"
    subprocess.run([str(FFMPEG), "-y", "-loglevel", "error", "-i", str(src),
                    "-af", af, "-ar", "44100", str(dst)], check=True)


def excite(src: Path, dst: Path, amount: float) -> None:
    """补高频。频段按实测定，不是照抄来的。

    原来写的是激励源 7 kHz、高架 9.5 kHz，但训练集和分离人声在这两处几乎是空的
    （8-12 kHz 只占 0.6%，谱边缘中位 8.7 kHz），等于在空房间里点灯：
    实测整条母带链只把「2-8k / 0-1k」从 3.98% 抬到 4.39%，人耳听不出来。

    中文辅音（s/sh/x/c/q/ch/z/zh/j）的能量在 2-4 kHz，实测那里只有 1.27%。
    所以把激励源下移到 3 kHz、高架下移到 2.5 kHz。三首歌实测同一套参数能把
    该比值提到 2.8~3.5 倍（《晴天》4.37%→12.02%、《雨爱》7.02%→20.64%、
    《棠梨煎雪》3.91%→13.58%）。

    为什么只在这里补：查过 RVC 的 rvc/infer/pipeline.py，输入端先做 EQ 会被模型
    完全吃掉（输出频谱被强行拉回训练集音色，实测 2.47% vs 不做 2.52%，无差别），
    所以清晰度只能加在模型之后，改输入或重训都没用。
    """
    # amount 由频谱平坦度推导，取值 0.45 / 0.7 / 0.9。
    # 0.7 那档对应实测过的 aexciter 0.55 / 高架 6.0 dB，其余按同一比例缩放。
    ex = amount * 0.55
    shelf = amount * 5.2
    # 末尾必须挂限幅：高架最多加 7.7 dB，实测能把峰值顶到 0.00 dBFS。
    # 这一级写的是 int16 wav，一旦削波就是硬失真，后面的压缩器和响度
    # 标准化都补不回来。attack 必须给到 0.5ms，5ms 时瞬态会冲过限幅点。
    # level=false 是为了不让 alimiter 自作主张再抬电平。
    # 净增益保持 0 dB（-6/+6 对消），否则人声与伴奏的比例会变。
    af = (f"volume=-6dB,"
          f"aexciter=amount={ex:.2f}:drive=6.0:freq=3000:ceil=10000:blend=0.20,"
          f"highshelf=g={shelf:.1f}:f=2500,volume=6dB,"
          f"alimiter=limit=0.85:attack=0.5:release=40:level=false")
    subprocess.run([str(FFMPEG), "-y", "-loglevel", "error", "-i", str(src),
                    "-af", af, "-ar", "44100", str(dst)], check=True)


def _presence_shelf(mix: np.ndarray, sr: int, work: Path) -> np.ndarray:
    """给整首歌混音加一道临场感高架（线性 EQ，不产生谐波失真）。

    走 ffmpeg 而不是自己卷积，是为了保住双声道与原有声道顺序——手写
    FIR 容易把左右声道搞反，而这里混音是 L/R 两个独立通道。

    中间文件用 float32 写，避免 int16 在响度标准化之前就先削掉峰值。
    """
    raw = work / "_pre_shelf.wav"
    eqd = work / "_post_shelf.wav"
    sf.write(str(raw), mix, sr, subtype="FLOAT")
    subprocess.run([str(FFMPEG), "-y", "-loglevel", "error", "-i", str(raw),
                    "-af", MIX_PRESENCE, "-c:a", "pcm_f32le", str(eqd)], check=True)
    y, _ = sf.read(str(eqd), always_2d=True, dtype="float32")
    return y


# ---- 语音条专用混音（style="voice"，默认）----
# 针对 QQ 语音条（单声道、24k、低码率）优化的混音链：
# 《红色高跟鞋》实测人声比伴奏小 4 dB，再被 QQ 语音条（单声道、24k、低码率）一压，咬字全糊。
# 这一版：人声与伴奏先对齐响度、人声再高 5.5 dB；人声出来时伴奏自动让 5 dB；伴奏 2.5 kHz 挖 4 dB
# 给咬字让位；混响降到 6%；单声道；只留语音条传得过去的 120 Hz–7.5 kHz；-16 LUFS、峰值 -1 dBFS。
VOICE_MIX = dict(var_db=2.8, reverb_wet=0.14, duck_db=2.2, acc_dip_db=2.8, shelf_db=1.8,
                 hp_hz=95, lp_hz=13500, target_lufs=-15.0, peak_dbfs=-1.0)


def _duck(acc_st: np.ndarray, vocal: np.ndarray, depth_db: float, sr: int) -> np.ndarray:
    """人声越响，伴奏压得越低（最多 depth_db）。50 ms 包络 + 120 ms 平滑，避免抽气感。"""
    env = np.sqrt(uniform_filter1d(vocal.astype("float64") ** 2, size=max(1, int(0.05 * sr))))
    env = env / (np.percentile(env, 95) + 1e-9)
    env = uniform_filter1d(np.clip(env, 0, 1), size=max(1, int(0.12 * sr)))
    return (acc_st * (10 ** (-depth_db * env / 20))[:, None]).astype("float32")


def _set_lufs(meter, x: np.ndarray, target: float) -> np.ndarray:
    loud = meter.integrated_loudness(x if x.ndim == 2 else x[:, None])
    if not np.isfinite(loud) or loud < -70:
        return x
    return pyln.normalize.loudness(x, loud, target).astype("float32")


def master_voice(voc_exc: Path, acc_shifted: Path, out_mp3: Path, work: Path,
                 reverb_override: float | None = None) -> dict:
    p = VOICE_MIX
    v, sr = sf.read(str(voc_exc), always_2d=True, dtype="float32")
    mono = v.mean(axis=1)
    wet = p["reverb_wet"] if reverb_override is None else reverb_override
    vocal = Pedalboard([
        HighpassFilter(90),
        Compressor(threshold_db=-18, ratio=3, attack_ms=8, release_ms=120),
        Reverb(room_size=0.28, damping=0.62, wet_level=wet, dry_level=1.0 - wet, width=1.0),
    ])(mono, sr).astype("float32")
    a, sr_a = sf.read(str(acc_shifted), always_2d=True, dtype="float32")
    if sr_a != sr:
        a = librosa.resample(a.T, orig_sr=sr_a, target_sr=sr).T.astype("float32")
    a = Pedalboard([PeakFilter(cutoff_frequency_hz=2500, gain_db=-p["acc_dip_db"], q=0.7)])(a.T, sr).T.astype("float32")
    n = min(len(vocal), len(a))
    vocal, a = vocal[:n], a[:n]
    meter = pyln.Meter(sr)
    vocal = _set_lufs(meter, vocal, -20.0 + p["var_db"])
    a = _set_lufs(meter, a, -20.0)
    a = _duck(a, vocal, p["duck_db"], sr)
    var = meter.integrated_loudness(vocal[:, None]) - meter.integrated_loudness(a)
    mix = (a + vocal[:, None]).mean(axis=1)  # 单声道：伴奏左右合一 + 人声
    mix = Pedalboard([
        HighShelfFilter(cutoff_frequency_hz=2500, gain_db=p["shelf_db"]),
        HighpassFilter(p["hp_hz"]),
        LowpassFilter(p["lp_hz"]),
    ])(mix.astype("float32"), sr)
    loud = meter.integrated_loudness(mix[:, None])
    mix = _set_lufs(meter, mix, p["target_lufs"])
    peak = float(np.max(np.abs(mix)))
    lim = 10 ** (p["peak_dbfs"] / 20)
    if peak > lim:
        mix = mix * (lim / peak)
    tmp_wav = work / "mix.wav"
    sf.write(str(tmp_wav), mix, sr, subtype="PCM_16")
    subprocess.run([str(FFMPEG), "-y", "-loglevel", "error", "-i", str(tmp_wav),
                    "-ac", "1", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "160k",
                    str(out_mp3)], check=True)
    return {"output": str(out_mp3), "style": "voice", "loudness_before": round(float(loud), 1),
            "var_db": round(float(var), 1), "peak": round(peak, 3)}


def master(vocal: Path, acc: Path, out_mp3: Path, info: Analysis,
           work: Path, reverb_override: float | None = None, style: str = "voice") -> dict:
    work.mkdir(exist_ok=True)

    # 1. 伴奏移调（先查真实采样率，asetrate 的倍率要基于它）
    sr_a = int(sf.info(str(acc)).samplerate)
    acc_shifted = work / "acc_shifted.wav"
    shift_audio(acc, acc_shifted, info.pitch_shift, sr=sr_a)

    # 2. 人声激励
    voc_exc = work / "voc_excited.wav"
    excite(vocal, voc_exc, info.excite_amount)

    if style == "voice":
        return master_voice(voc_exc, acc_shifted, out_mp3, work, reverb_override)

    # 3. 压缩 + 混响（pedalboard，与 AICoverGen 同引擎）——以下是 style="hifi"（原混法）
    v, sr = sf.read(str(voc_exc), always_2d=True, dtype="float32")
    mono = v.mean(axis=1)
    wet = info.reverb_wet if reverb_override is None else reverb_override
    board = Pedalboard([
        Compressor(threshold_db=-18, ratio=info.compress_ratio,
                   attack_ms=8, release_ms=120),
        Reverb(room_size=0.15, damping=0.7,
               wet_level=wet, dry_level=1.0 - wet, width=1.0),
    ])
    processed = board(mono, sr)
    processed = np.asarray(processed, dtype="float32")

    # 4. 混音（shift_audio 统一输出 44.1k）
    a, sr_a = sf.read(str(acc_shifted), always_2d=True, dtype="float32")
    if sr_a != sr:
        a = librosa.resample(a.T, orig_sr=sr_a, target_sr=sr).T
    n = min(len(processed), len(a))
    vocal_st = np.stack([processed[:n], processed[:n]], axis=1)
    mix = vocal_st + a[:n]

    # 4.5 混音临场感
    #     只对人声做激励是不够的：实测「2-8k / 0-1k」只从 3.9% 抬到 5.6%，
    #     因为混音的低频被伴奏（贝斯/鼓）占满，人声那点提升被稀释掉了。
    #     在混音上再加一道 +5.5 dB / 2.5 kHz 的线性高架，才落到 13.7%，
    #     与用户试听后选定的第 3 档一致（三首歌都验过）。
    #     这里用线性 EQ 而不是激励器，避免对贝斯和底鼓产生谐波失真。
    mix = _presence_shelf(mix, sr, work)

    # 5. 响度标准化（两遍式，避免单遍 loudnorm 过冲）
    meter = pyln.Meter(sr)
    loud = meter.integrated_loudness(mix)
    if np.isfinite(loud) and loud > -70:
        mix = pyln.normalize.loudness(mix, loud, -14.0)
    peak = float(np.max(np.abs(mix)))
    if peak > 0.95:
        mix = mix * (0.95 / peak)

    tmp_wav = work / "mix.wav"
    sf.write(str(tmp_wav), mix, sr)
    subprocess.run([str(FFMPEG), "-y", "-loglevel", "error", "-i", str(tmp_wav),
                    "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "192k",
                    str(out_mp3)], check=True)

    return {"output": str(out_mp3), "loudness_before": round(float(loud), 1),
            "peak": round(peak, 3)}


def run(vocal: Path, acc: Path, out_mp3: Path, work: Path,
        pitch_override: int | None = None,
        reverb_override: float | None = None) -> dict:
    info = analyze(vocal)
    if pitch_override is not None:
        info.pitch_shift = pitch_override
    result = master(vocal, acc, out_mp3, info, work, reverb_override)
    result["analysis"] = asdict(info)
    return result


def _cli() -> int:
    import argparse

    ap = argparse.ArgumentParser(description="翻唱母带链")
    ap.add_argument("vocal", help="RVC 转换后的人声 wav")
    ap.add_argument("acc", help="伴奏 wav")
    ap.add_argument("out", help="输出 mp3")
    ap.add_argument("pitch", type=int, nargs="?", default=0, help="为了跟调，需要给伴奏移几个半音")
    ap.add_argument("--analysis", default="", help="用来做分析的原始干声（不填就用 vocal）")
    ap.add_argument("--reverb", type=float, default=None, help="混响湿度覆盖值")
    ap.add_argument("--style", choices=["voice", "hifi"], default="voice",
                    help="voice=QQ 语音条专用（默认，单声道、人声靠前）；hifi=原来的立体声混法")
    a = ap.parse_args()
    info = analyze(Path(a.analysis or a.vocal))
    # 变调以调用方为准：人声已经由 cover.py 按这个半音数转过了
    info.pitch_shift = int(a.pitch)
    work_root = BASE / "work"
    work_root.mkdir(parents=True, exist_ok=True)
    try:
        with tempfile.TemporaryDirectory(prefix="master-", dir=str(work_root)) as td:
            r = master(Path(a.vocal), Path(a.acc), Path(a.out), info, Path(td), a.reverb, a.style)
            r["analysis"] = asdict(info)
            print(json.dumps(r, ensure_ascii=False), flush=True)
            return 0
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=False), flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(_cli())
