"""Convert a safetensors RVC checkpoint + config JSON into a standard RVC .pth file.

Usage: python convert_model.py <name> [model_dir]
"""
import json
import os
import sys
import torch
from safetensors.torch import load_file

base = os.path.abspath(sys.argv[2]) if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)), "model")
name = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("SING_VOICE_MODEL", "default")
sd = load_file(os.path.join(base, f"{name}.safetensors"))
with open(os.path.join(base, f"{name}.json"), encoding="utf-8") as f:
    cfg = json.load(f)

keys = list(sd.keys())
if keys and keys[0].startswith("weight."):
    sd = {k[len("weight."):]: v for k, v in sd.items()}

cpt = {
    "config": cfg["config"],
    "weight": sd,
    "f0": cfg.get("f0", 1),
    "version": cfg.get("version", "v2"),
    "info": cfg.get("info", ""),
}
out = os.path.join(base, f"{name}.pth")
torch.save(cpt, out)
print("saved:", out, "sr:", cfg["config"][-1])
