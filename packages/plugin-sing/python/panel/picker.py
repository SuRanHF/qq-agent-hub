"""独立的文件选择器：由 server.py 以子进程启动，把选中的路径打到 stdout。

单独进程的原因是 tkinter 必须在主线程跑，而服务端是多线程的。
用法：python picker.py [model|audio]
"""
import sys
import tkinter as tk
from tkinter import filedialog

if sys.stdout:
    sys.stdout.reconfigure(encoding="utf-8")

kind = sys.argv[1] if len(sys.argv) > 1 else "model"

root = tk.Tk()
root.withdraw()
root.attributes("-topmost", True)
root.update()

if kind == "audio":
    paths = filedialog.askopenfilenames(
        title="选择要做试听素材的音频",
        filetypes=[
            ("音频文件", "*.mp3 *.wav *.flac *.m4a *.aac *.ogg *.opus *.wma *.aiff *.aif"),
            ("所有文件", "*.*"),
        ],
    )
else:
    paths = filedialog.askopenfilenames(
        title="选择 RVC 模型（.pth / .safetensors，可同时选 .index）",
        filetypes=[("RVC 模型 / 索引", "*.pth *.safetensors *.index"), ("所有文件", "*.*")],
    )

if paths:
    print("\n".join(paths))
root.destroy()
