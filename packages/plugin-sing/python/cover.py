# RVC inference driver: converts a vocal stem to the target voice model.
# Usage: python cover.py <input> <out.wav> [pitch] [f0_method] [split] [model_name]
import os
import shutil
import sys
import traceback

SING = os.path.dirname(os.path.abspath(__file__))  # 按脚本自身位置推导，换目录也能用
os.chdir(SING)                 # rvc_cli 用 cwd 解析模型路径
sys.path.insert(0, os.path.join(SING, "rvc_cli"))

# rmvpe 期望在 <cwd>/rvc_cli/rvc/models/predictors/rmvpe.pt
rmvpe_target = os.path.join(SING, "rvc_cli", "rvc", "models", "predictors", "rmvpe.pt")
rmvpe_src = os.path.join(SING, "model", "rmvpe.pt")
os.makedirs(os.path.dirname(rmvpe_target), exist_ok=True)
if not os.path.exists(rmvpe_target) and os.path.exists(rmvpe_src):
    shutil.copyfile(rmvpe_src, rmvpe_target)

from rvc_cli.rvc.infer.infer import VoiceConverter  # noqa: E402

def main():
    src = os.path.abspath(sys.argv[1])
    dst = os.path.abspath(sys.argv[2])
    pitch = int(sys.argv[3]) if len(sys.argv) > 3 else 0
    f0_method = sys.argv[4] if len(sys.argv) > 4 else "rmvpe"
    split = len(sys.argv) > 5 and sys.argv[5] == "split"
    model_name = sys.argv[6] if len(sys.argv) > 6 else os.environ.get("SING_VOICE_MODEL", "default")
    model = os.path.join(SING, "model", model_name + ".pth")

    # faiss 的 C++ 层读不了非 ASCII 路径。索引若在中文目录下，先复制到临时 ASCII 路径再用。
    def _ascii_index_path(index_path):
        if not os.path.exists(index_path):
            return ""
        if all(ord(ch) < 128 for ch in os.path.abspath(index_path)):
            return os.path.abspath(index_path)
        import hashlib
        import tempfile
        tag = hashlib.md5(os.path.abspath(index_path).encode("utf-8")).hexdigest()[:8]
        cache = os.path.join(tempfile.gettempdir(), "rvc-index")
        os.makedirs(cache, exist_ok=True)
        dst_index = os.path.join(cache, "voice-%s.index" % tag)
        if not os.path.exists(dst_index) or os.path.getmtime(dst_index) < os.path.getmtime(index_path):
            shutil.copyfile(index_path, dst_index)
        return dst_index

    index_path = _ascii_index_path(os.path.join(SING, "model", model_name + ".index"))

    conv = VoiceConverter()
    print("[1/2] loading hubert ...", flush=True)
    conv.load_hubert("contentvec")
    print("[2/2] converting ...", flush=True)
    conv.convert_audio(
        audio_input_path=src,
        audio_output_path=dst,
        model_path=model,
        index_path=index_path,
        pitch=pitch,
        f0_method=f0_method,
        # 索引权重越低越保留源音频的语气/起伏（更口语），越高越像训练音色但更平。
        # 保留度 protect 越高越保留源音频的辅音与呼吸感。两个都可以用环境变量临时调。
        index_rate=(float(os.environ.get("RVC_INDEX_RATE", "0.60")) if index_path else 0.0),
        # 音量包络混合：1.0=完全跟原唱动态，低了更平但不容易出电音
        volume_envelope=float(os.environ.get("RVC_VOLUME_ENVELOPE", "1")),
        protect=float(os.environ.get("RVC_PROTECT", "0.30")),
        hop_length=64,
        split_audio=split,
        f0_autotune=False,
        embedder_model="contentvec",
        clean_audio=False,
        export_format="WAV",
        sid=0,
    )
    print("OK ->", dst, os.path.getsize(dst), "bytes", flush=True)

try:
    main()
except Exception:
    traceback.print_exc()
    sys.exit(1)
