"""人声分离：mel-band-roformer-karaoke 分离器封装。

比 demucs htdemucs 强在哪：这个权重是 karaoke 专门训的，会把**和声/伴唱**也
从伴奏里剥掉（demucs 只分 vocal / no_vocals，伴唱经常漏进伴奏里，翻唱时听起来
像原唱和她在二重唱）。

用法：
    python sep-roformer.py <输入音频> <输出目录> [--batch 4]
产出：
    <输出目录>/vocals.wav      人声（单声道，44.1k）
    <输出目录>/no_vocals.wav   伴奏（立体声，保留原采样率）

设计要点（都是踩过的坑，别随手改）：
  * 必须**独立进程**跑。mel-band-roformer 加载过之后 RVC 推理会从 4 秒劣化到
    257 秒（分配器状态被破坏），卸载模型也救不回来，只能靠进程隔离。
  * batch_size 显式压到 4。config 默认 8，在 6~8 GB 卡上会反复 cudaMalloc/free，
    实测 60 秒音频要 100+ 秒；batch 4 是 8 秒。
  * 跑完把缓存还给驱动（empty_cache），否则紧接着的 RVC 会显存不够走 PCIe。
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path

SEP_ROOT = Path(__file__).resolve().parent / "sep"
SEP_DIR = SEP_ROOT / "mel-band-roformer-karaoke"
SEP_MODEL = SEP_DIR / "mel_band_roformer_karaoke_becruily.ckpt"
SEP_CONFIG = SEP_DIR / "config_karaoke_becruily.yaml"

SEP_RELEASE = os.environ.get("SEP_RELEASE", "1") == "1"
SEP_BATCH = int(os.environ.get("SEP_BATCH", "4"))


def _release_gpu() -> None:
    try:
        import gc

        import torch

        gc.collect()
        torch.cuda.empty_cache()
    except Exception:
        pass


def to_mono(x):
    if x.ndim == 1:
        return x
    axis = 0 if x.shape[0] <= x.shape[1] else 1
    return x.mean(axis=axis)


def to_frames(x):
    if x.ndim == 1:
        return x
    axis = 0 if x.shape[0] <= x.shape[1] else 1
    return __import__("numpy").moveaxis(x, axis, 1)


def build_separator():
    if not SEP_MODEL.is_file():
        raise FileNotFoundError(f"分离权重缺失：{SEP_MODEL}")
    if not SEP_CONFIG.is_file():
        raise FileNotFoundError(f"分离配置缺失：{SEP_CONFIG}")
    if str(SEP_ROOT) not in sys.path:
        sys.path.insert(0, str(SEP_ROOT))
    from preprocess.tools.vocal_separation.model import VocalSeparator

    sep = VocalSeparator(
        sep_model_path=str(SEP_MODEL),
        sep_config_path=str(SEP_CONFIG),
        der_model_path="",
        der_config_path="",
        chunk_length_sec=8,
        use_der=False,
        model_type="mel_band_roformer",
        device="cuda",
        verbose=False,
    )
    sep.sep_config.inference.batch_size = SEP_BATCH
    return sep


def run_once(sep, src: Path, out_dir: Path) -> dict:
    import numpy as np
    import soundfile as sf

    out_dir.mkdir(parents=True, exist_ok=True)
    out = sep.process(str(src))
    sr = int(out.sample_rate)
    vocals = to_mono(np.asarray(out.vocals))
    acc = np.asarray(out.accompaniment)
    vocal_path = out_dir / "vocals.wav"
    acc_path = out_dir / "no_vocals.wav"
    sf.write(str(vocal_path), vocals, sr)
    sf.write(str(acc_path), to_frames(acc), sr)
    return {
        "ok": True,
        "vocals": str(vocal_path),
        "instrumental": str(acc_path),
        "sample_rate": sr,
        "duration": round(len(vocals) / sr, 2),
    }


def main() -> int:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    if len(args) != 2:
        print("用法: python sep-roformer.py <输入音频> <输出目录>", file=sys.stderr)
        return 2
    src, out_dir = Path(args[0]), Path(args[1])
    if not src.is_file():
        print(f"输入不存在：{src}", file=sys.stderr)
        return 3
    try:
        sep = build_separator()
        result = run_once(sep, src, out_dir)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=False), flush=True)
        return 1
    finally:
        if SEP_RELEASE:
            _release_gpu()
    print(json.dumps(result, ensure_ascii=False), flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
