"""唱歌音色面板 — 本地服务端（只用标准库）。

功能：
  · 列出 sing/model 里的音色模型（.pth），带备注
  · 导入新模型（原生文件对话框 / 粘贴路径），自动配对同名 .index
  · 一键切换当前音色（写 sing/voice-config.json，即时生效，不用重启）
  · 试听：可拖入自己的音频当素材，可调变调，结果按（音色|素材|变调）缓存
  · 删除（移到 panel/trash，不真删）

启动：pythonw server.py   （或用同目录的启动脚本）
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

BASE = os.path.dirname(os.path.abspath(__file__))
SING = os.path.dirname(BASE)
MODEL_DIR = os.path.join(SING, "model")
CONF = os.path.join(SING, "voice-config.json")
COVER = os.path.join(SING, "cover.py")
VENV_PY = os.path.join(SING, "venv", "Scripts", "python.exe") if os.name == "nt" else os.path.join(SING, "venv", "bin", "python")
NOTES = os.path.join(BASE, "voices.json")
SETTINGS = os.path.join(BASE, "settings.json")
PREVIEW_DIR = os.path.join(BASE, "preview")
SAMPLES_DIR = os.path.join(BASE, "samples")
TRASH_DIR = os.path.join(BASE, "trash")
BUILTIN_REF = os.path.join(BASE, "assets", "reference.wav")
LOG = os.path.join(BASE, "panel.log")
PORT = int(os.environ.get("SING_PANEL_PORT", "7799"))

DEP_MODELS = {"hubert_base", "rmvpe", "sing-base"}  # 这些不是音色（特征/音高），别让人当音色选
CLIP_SECONDS = 15        # 导入的自定义素材最多截这么长（试听够用，转换快）
UPLOAD_MAX = 200 * 1024 * 1024
FFMPEG_CANDIDATES = [
    os.environ.get("SING_FFMPEG", ""),
    os.path.join(os.path.dirname(SING), "video", "bin", "ffmpeg.exe" if os.name == "nt" else "ffmpeg"),
    shutil.which("ffmpeg") or "",
]
FFMPEG_CANDIDATES = [p for p in FFMPEG_CANDIDATES if p]

JOBS = {}
JOBS_LOCK = threading.Lock()
PREVIEW_LOCK = threading.Lock()   # 一次只跑一个转换，别让显卡/CPU 互相抢
COUNT = {"busy": 0}

# 面板自己是 pythonw（无窗口），但子进程 ffmpeg / python / cover.py 都是控制台程序，
# 默认会各弹一个黑框。CREATE_NO_WINDOW 让它们照样跑、只是不显示窗口。
NO_WINDOW = 0x08000000 if os.name == "nt" else 0
PYW = os.path.join(SING, "venv", "Scripts", "pythonw.exe") if os.name == "nt" else VENV_PY
_DUR_CACHE = {}


def run_hidden(cmd, timeout=600):
    """跑一个子进程，不带控制台窗口。"""
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                          errors="replace", timeout=timeout, creationflags=NO_WINDOW)


def log(msg):
    line = f"[{time.strftime('%H:%M:%S')}] {msg}"
    print(line, flush=True)
    try:
        with open(LOG, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def ffmpeg_path():
    for p in FFMPEG_CANDIDATES:
        if os.path.exists(p):
            return p
    return None


# ---------- 配置读写 ----------

def _read_json(path, default):
    try:
        with open(path, encoding="utf-8-sig") as f:
            j = json.load(f)
        return j if isinstance(j, (dict, list)) else default
    except (OSError, ValueError):
        return default


def _write_json(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)  # 原子替换，避免别的进程读到半个文件


def read_conf():
    return _read_json(CONF, {})


def write_conf(patch):
    conf = read_conf()
    conf.update(patch)
    _write_json(CONF, conf)
    return conf


def read_notes():
    return _read_json(NOTES, {})


def write_notes(d):
    _write_json(NOTES, d)


def read_settings():
    s = _read_json(SETTINGS, {})
    s.setdefault("sample", "builtin")
    s.setdefault("pitch", 0)
    # 生产设置（跟试听无关）：自动变调 / 母带链，默认都开
    s.setdefault("autoPitch", True)
    s.setdefault("mastering", True)
    return s


def write_settings(patch):
    s = read_settings()
    s.update(patch)
    _write_json(SETTINGS, s)
    return s


# ---------- 音色库 ----------

def safe_name(name):
    if not isinstance(name, str) or not name:
        return None
    if not re.fullmatch(r"[\w\u4e00-\u9fff\-. ]{1,80}", name):
        return None
    if ".." in name or "/" in name or "\\" in name:
        return None
    return name


def list_voices():
    conf = read_conf()
    notes = read_notes()
    cur = str(conf.get("voiceModel") or "")
    out = []
    if not os.path.isdir(MODEL_DIR):
        return {"current": cur, "voices": []}
    for fn in sorted(os.listdir(MODEL_DIR)):
        if not fn.lower().endswith(".pth"):
            continue
        name = fn[:-4]
        p = os.path.join(MODEL_DIR, fn)
        idx = os.path.join(MODEL_DIR, name + ".index")
        st = os.stat(p)
        meta = notes.get(name) or {}
        out.append({
            "name": name,
            "note": meta.get("note", ""),
            "size": st.st_size,
            "mtime": int(st.st_mtime),
            "hasIndex": os.path.exists(idx),
            "indexSize": os.path.getsize(idx) if os.path.exists(idx) else 0,
            "current": (name == cur),
            "filename": fn,
        })
    return {
        "current": cur,
        "voices": out,
        "settings": read_settings(),
        "builtin": {"id": "builtin", "label": "内置参考人声", "dur": probe_duration(BUILTIN_REF)},
    }


# ---------- 试听素材 ----------

def samples_index():
    return _read_json(os.path.join(SAMPLES_DIR, "samples.json"), [])


def write_samples_index(items):
    _write_json(os.path.join(SAMPLES_DIR, "samples.json"), items)


def probe_duration(path):
    """用 ffmpeg 探时长；没有 ffmpeg 就退回 0（只影响显示）。结果按路径+修改时间缓存。"""
    ff = ffmpeg_path()
    if not ff or not os.path.exists(path):
        return 0.0
    try:
        st = os.stat(path)
        ck = (path, st.st_mtime, st.st_size)
        if ck in _DUR_CACHE:
            return _DUR_CACHE[ck]
    except OSError:
        ck = None
    dur = 0.0
    try:
        r = run_hidden([ff, "-hide_banner", "-i", path], timeout=60)
        m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", r.stderr or "")
        if m:
            dur = int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    except Exception:  # noqa: BLE001
        pass
    if ck:
        _DUR_CACHE[ck] = dur
    return dur


def import_sample(src_path, display_name=None):
    """把任意音频转成 44.1k 单声道 wav，长的话截一段，存进 samples/。"""
    ff = ffmpeg_path()
    if not ff:
        raise RuntimeError("找不到 ffmpeg，没法转码音频")
    if not os.path.exists(src_path):
        raise RuntimeError("文件不存在")
    total = probe_duration(src_path)
    if total and total < 1.0:
        raise RuntimeError("这个音频太短了（不到 1 秒）")
    os.makedirs(SAMPLES_DIR, exist_ok=True)
    label = (display_name or os.path.basename(src_path))
    label = os.path.splitext(label)[0]
    sid = hashlib.md5(f"{src_path}|{time.time()}".encode()).hexdigest()[:10]
    dst = os.path.join(SAMPLES_DIR, sid + ".wav")
    cmd = [ff, "-hide_banner", "-loglevel", "error", "-y"]
    if total > CLIP_SECONDS + 5:
        cmd += ["-ss", f"{max(total * 0.15, 0):.2f}"]  # 跳过前奏，别截到一片安静
    cmd += ["-t", str(CLIP_SECONDS), "-i", src_path, "-ac", "1", "-ar", "44100", "-c:a", "pcm_s16le", dst]
    r = run_hidden(cmd, timeout=600)
    if r.returncode != 0 or not os.path.exists(dst) or os.path.getsize(dst) < 4096:
        raise RuntimeError("转码失败：" + (r.stderr or "")[-200:])
    dur = probe_duration(dst)
    items = [x for x in samples_index() if x.get("id") != sid]
    items.append({"id": sid, "label": label, "dur": round(dur, 2), "src": src_path,
                  "added": int(time.time()), "truncated": bool(total > CLIP_SECONDS + 5)})
    write_samples_index(items)
    log(f"导入试听素材：{label} → {sid}.wav（{dur:.1f}s）")
    return {"id": sid, "label": label, "dur": round(dur, 2)}


def sample_path(sid):
    if sid in (None, "", "builtin"):
        return BUILTIN_REF
    if not re.fullmatch(r"[0-9a-f]{10}", str(sid)):
        return None
    p = os.path.join(SAMPLES_DIR, sid + ".wav")
    return p if os.path.exists(p) else None


# ---------- 试听 ----------

def preview_key(voice, sample, pitch):
    raw = f"{voice}|{sample}|{pitch}"
    return hashlib.md5(raw.encode()).hexdigest()[:12]


def preview_file(key):
    return os.path.join(PREVIEW_DIR, key + ".wav")


def run_cover(model, ref_wav, out_wav, pitch):
    """跑一遍 RVC（单段：参考人声直接换成目标音色）。"""
    steps = [(model, ref_wav, out_wav, pitch)]

    for m, src, dst, p in steps:
        if os.path.exists(dst):
            os.remove(dst)
        cmd = [VENV_PY, COVER, src, dst, str(p), "rmvpe", "", m]
        r = run_hidden(cmd, timeout=1800)
        if r.returncode != 0 or not os.path.exists(dst) or os.path.getsize(dst) < 1024:
            raise RuntimeError(f"RVC 转换失败（{m}）：{(r.stdout or '')[-160:]}{(r.stderr or '')[-260:]}")
    mid = out_wav.replace(".wav", ".base.wav")
    if os.path.exists(mid):
        os.remove(mid)


def start_preview(voice, sample="builtin", pitch=0, key=None):
    key = key or preview_key(voice, sample, pitch)
    jid = hashlib.md5(f"{key}|{time.time()}".encode()).hexdigest()[:10]
    with JOBS_LOCK:
        JOBS[jid] = {"state": "running", "msg": "转换中…", "voice": voice,
                     "key": key, "pitch": pitch, "sample": sample,
                     "t0": time.time(), "cached": False}
        COUNT["busy"] += 1

    ref = sample_path(sample)
    if not ref:
        with JOBS_LOCK:
            JOBS[jid].update({"state": "error", "msg": "试听素材不见了"})
            COUNT["busy"] -= 1
        return jid, key

    def work():
        try:
            os.makedirs(PREVIEW_DIR, exist_ok=True)
            out = preview_file(key)
            tmp = os.path.join(PREVIEW_DIR, f".{jid}.tmp.wav")
            with PREVIEW_LOCK:  # 一次只跑一个，跑完才轮到下一个
                run_cover(voice, ref, tmp, int(pitch))
            os.replace(tmp, out)
            with JOBS_LOCK:
                JOBS[jid].update({"state": "done", "msg": "好了"})
            log(f"试听生成完成：{voice} pitch={pitch} sample={sample}")
        except Exception as e:  # noqa: BLE001
            with JOBS_LOCK:
                JOBS[jid].update({"state": "error", "msg": str(e)[:400]})
            log(f"试听失败：{voice} → {e}")
        finally:
            with JOBS_LOCK:
                COUNT["busy"] -= 1

    threading.Thread(target=work, daemon=True).start()
    return jid, key


def warm_all(delay=8):
    """后台把「内置素材 + 变调 0」的试听先跑一遍，用户点开就秒开。
    自定义素材/其它变调按需生成，不预跑（省时间）。"""
    time.sleep(delay)
    try:
        for fn in sorted(os.listdir(MODEL_DIR)):
            if not fn.lower().endswith(".pth"):
                continue
            n = fn[:-4]
            if n in DEP_MODELS:
                continue
            key = preview_key(n, "builtin", 0)
            if os.path.exists(preview_file(key)):
                continue
            start_preview(n, "builtin", 0, key)
            while COUNT["busy"] > 0:
                time.sleep(3)
        log("预生成试听完成")
    except Exception as e:  # noqa: BLE001
        log(f"预生成试听出错：{e}")


# ---------- 导入模型 ----------

def pick_files(kind="model"):
    helper = os.path.join(BASE, "picker.py")
    py = PYW if os.path.exists(PYW) else VENV_PY
    r = run_hidden([py, helper, kind], timeout=900)
    return [ln.strip() for ln in (r.stdout or "").splitlines() if ln.strip()]


def import_model(pth_path, index_path, note):
    pth_path = (pth_path or "").strip('" ')
    if not pth_path or not os.path.exists(pth_path):
        raise RuntimeError("找不到模型文件")
    if not pth_path.lower().endswith((".pth", ".safetensors")):
        raise RuntimeError("只接受 .pth / .safetensors")
    name = os.path.splitext(os.path.basename(pth_path))[0]
    name = safe_name(re.sub(r"[^\w\u4e00-\u9fff\-. ]", "_", name))
    if not name:
        raise RuntimeError("文件名不能用")
    if name in DEP_MODELS:
        raise RuntimeError(f"{name} 是底座/依赖模型，不能当音色导入")
    os.makedirs(MODEL_DIR, exist_ok=True)
    dst = os.path.join(MODEL_DIR, name + os.path.splitext(pth_path)[1].lower())
    if os.path.exists(dst):
        raise RuntimeError(f"已经有同名模型：{os.path.basename(dst)}，先删掉或改名")
    shutil.copyfile(pth_path, dst)
    log(f"导入模型 {pth_path} → {dst}")

    has_index = False
    if index_path and os.path.exists(index_path):
        shutil.copyfile(index_path, os.path.join(MODEL_DIR, name + ".index"))
        has_index = True
        log(f"导入索引 {index_path}")

    notes = read_notes()
    notes[name] = {"note": (note or "").strip(), "added": int(time.time())}
    write_notes(notes)
    return {"name": name, "hasIndex": has_index}


# ---------- HTTP ----------

class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=BASE, **kw)

    def log_message(self, fmt, *args):
        pass

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if not n:
            return {}
        try:
            return json.loads(self.rfile.read(n).decode("utf-8"))
        except ValueError:
            return {}

    def _send_file(self, path, ctype):
        if not path or not os.path.exists(path):
            return self._json({"error": "没有这个文件"}, 404)
        size = os.path.getsize(path)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        with open(path, "rb") as f:
            shutil.copyfileobj(f, self.wfile)
        return None

    def do_GET(self):
        u = urlparse(self.path)
        p = unquote(u.path)
        if p == "/api/voices":
            return self._json(list_voices())
        if p == "/api/samples":
            items = samples_index()
            return self._json({"samples": items, "current": read_settings().get("sample", "builtin"),
                               "builtin": {"id": "builtin", "label": "内置参考人声", "dur": probe_duration(BUILTIN_REF)}})
        if p == "/api/job":
            jid = (parse_qs(u.query).get("id") or [""])[0]
            with JOBS_LOCK:
                return self._json(JOBS.get(jid) or {"state": "unknown"})
        if p.startswith("/preview/"):
            name = os.path.basename(p)
            if not re.fullmatch(r"[0-9a-f]{12}\.wav", name):
                return self._json({"error": "名字不对"}, 400)
            return self._send_file(os.path.join(PREVIEW_DIR, name), "audio/wav")
        if p.startswith("/sample/"):
            sid = os.path.basename(p)
            if sid in ("", "builtin.wav"):
                return self._send_file(BUILTIN_REF, "audio/wav")
            return self._send_file(sample_path(sid[:-4] if sid.endswith(".wav") else sid), "audio/wav")
        return super().do_GET()

    def do_POST(self):
        u = urlparse(self.path)
        p = unquote(u.path)
        if p == "/api/upload":  # 原始字节流，避免手写 multipart 解析
            return self._upload(u)
        b = self._body()
        try:
            if p == "/api/switch":
                name = safe_name(b.get("name"))
                if not name or not os.path.exists(os.path.join(MODEL_DIR, name + ".pth")):
                    return self._json({"error": "没有这个音色"}, 400)
                conf = write_conf({"voiceModel": name})
                log(f"切换音色 → {name}")
                return self._json({"ok": True, "current": conf.get("voiceModel")})

            if p == "/api/note":
                name = safe_name(b.get("name"))
                if not name:
                    return self._json({"error": "名字不对"}, 400)
                notes = read_notes()
                notes.setdefault(name, {})["note"] = str(b.get("note") or "").strip()[:200]
                write_notes(notes)
                return self._json({"ok": True})

            if p == "/api/pick":
                kind = "audio" if b.get("kind") == "audio" else "model"
                return self._json({"paths": pick_files(kind)})

            if p == "/api/import":
                return self._json({"ok": True, **import_model(b.get("pth"), b.get("index"), b.get("note"))})

            if p == "/api/sample_from_path":
                return self._json({"ok": True, **import_sample(b.get("path"), b.get("label"))})

            if p == "/api/sample_select":
                sid = b.get("id")
                if sid != "builtin" and not sample_path(sid):
                    return self._json({"error": "没有这个素材"}, 400)
                write_settings({"sample": sid or "builtin"})
                return self._json({"ok": True, **read_settings()})

            if p == "/api/sample_delete":
                sid = b.get("id")
                if not sample_path(sid) or sid == "builtin":
                    return self._json({"error": "没有这个素材"}, 400)
                items = [x for x in samples_index() if x.get("id") != sid]
                write_samples_index(items)
                try:
                    os.remove(sample_path(sid))
                except OSError:
                    pass
                if read_settings().get("sample") == sid:
                    write_settings({"sample": "builtin"})
                return self._json({"ok": True})

            if p == "/api/production":
                patch = {}
                for k in ("autoPitch", "mastering"):
                    if k in b:
                        patch[k] = bool(b.get(k))
                if not patch:
                    return self._json({"error": "没有要改的项"}, 400)
                st = write_settings(patch)
                log(f"生产设置更新：{patch}")
                return self._json({"ok": True, **st})

            if p == "/api/pitch":
                try:
                    pitch = int(b.get("pitch") or 0)
                except (TypeError, ValueError):
                    return self._json({"error": "变调要整数"}, 400)
                pitch = max(-24, min(24, pitch))
                return self._json({"ok": True, **write_settings({"pitch": pitch})})

            if p == "/api/preview":
                name = safe_name(b.get("name"))
                if not name:
                    return self._json({"error": "名字不对"}, 400)
                st = read_settings()
                sample = b.get("sample") or st.get("sample") or "builtin"
                pitch = int(b.get("pitch", st.get("pitch") or 0))
                pitch = max(-24, min(24, pitch))
                if not sample_path(sample):
                    sample = "builtin"
                key = preview_key(name, sample, pitch)
                if os.path.exists(preview_file(key)):
                    return self._json({"key": key, "url": f"/preview/{key}.wav", "cached": True})
                jid, key = start_preview(name, sample, pitch, key)
                return self._json({"job": jid, "key": key, "url": f"/preview/{key}.wav",
                                   "cached": False, "pitch": pitch, "sample": sample})

            if p == "/api/delete":
                name = safe_name(b.get("name"))
                if not name:
                    return self._json({"error": "名字不对"}, 400)
                if name == read_conf().get("voiceModel"):
                    return self._json({"error": "这是当前音色，先切到别的再删"}, 400)
                os.makedirs(TRASH_DIR, exist_ok=True)
                stamp = time.strftime("%Y%m%d-%H%M%S")
                moved = []
                for ext in (".pth", ".safetensors", ".index"):
                    src = os.path.join(MODEL_DIR, name + ext)
                    if os.path.exists(src):
                        dst = os.path.join(TRASH_DIR, f"{name}-{stamp}{ext}")
                        shutil.move(src, dst)
                        moved.append(os.path.basename(dst))
                log(f"删除音色 {name} → trash：{moved}")
                return self._json({"ok": True, "moved": moved})

            if p == "/api/open_folder":
                subprocess.Popen(["explorer", MODEL_DIR])
                return self._json({"ok": True})

            if p == "/api/quit":
                self._json({"ok": True})
                threading.Timer(0.3, lambda: os._exit(0)).start()
                return None

            return self._json({"error": "未知接口"}, 404)
        except Exception as e:  # noqa: BLE001
            log(f"接口出错 {p}：{e}")
            return self._json({"error": str(e)}, 500)

    def _upload(self, u):
        """拖进来的音频：原样落盘到临时文件，再转成 wav 存进 samples/。"""
        q = parse_qs(u.query)
        raw_name = unquote((q.get("name") or ["upload"])[0])
        n = int(self.headers.get("Content-Length") or 0)
        if n <= 0:
            return self._json({"error": "没收到文件"}, 400)
        if n > UPLOAD_MAX:
            return self._json({"error": "文件太大了（上限 200MB）"}, 413)
        ext = os.path.splitext(raw_name)[1].lower() or ".bin"
        if ext not in (".mp3", ".wav", ".flac", ".m4a", ".aac", ".ogg", ".opus", ".wma", ".aiff", ".aif"):
            return self._json({"error": f"不支持 {ext} 这种格式"}, 400)
        os.makedirs(SAMPLES_DIR, exist_ok=True)
        tmp = os.path.join(SAMPLES_DIR, f".upload-{time.time():.0f}{ext}")
        remaining = n
        try:
            with open(tmp, "wb") as f:
                while remaining > 0:
                    chunk = self.rfile.read(min(1 << 20, remaining))
                    if not chunk:
                        break
                    f.write(chunk)
                    remaining -= len(chunk)
            info = import_sample(tmp, raw_name)
            return self._json({"ok": True, **info})
        except Exception as e:  # noqa: BLE001
            log(f"上传素材失败：{e}")
            return self._json({"error": str(e)[:300]}, 500)
        finally:
            try:
                os.remove(tmp)
            except OSError:
                pass


class QuietServer(ThreadingHTTPServer):
    daemon_threads = True
    # Windows 上 SO_REUSEADDR 允许多个进程同时绑同一个端口（不是「复用已关闭的端口」
    # 那个语义），于是重复启动面板不会报错，而是悄悄多出一个监听者 —— 请求被老进程
    # 抢走，表现就是「代码明明改了，接口还是 404」。这里关掉，让第二次启动正常报
    # OSError，main() 就会改成「打开浏览器指过去」而不是再多开一个。
    allow_reuse_address = os.name != "nt"

    def handle_error(self, request, client_address):
        pass


def main():
    for d in (PREVIEW_DIR, SAMPLES_DIR, os.path.join(BASE, "assets")):
        os.makedirs(d, exist_ok=True)
    try:
        srv = QuietServer(("127.0.0.1", PORT), Handler)
    except OSError:
        # 已经有一个面板在跑：把浏览器指过去，不多开进程
        webbrowser.open(f"http://127.0.0.1:{PORT}")
        return
    log(f"唱歌面板已启动 http://127.0.0.1:{PORT}")
    threading.Timer(0.8, lambda: webbrowser.open(f"http://127.0.0.1:{PORT}")).start()
    if os.environ.get("SING_PANEL_WARM", "1") != "0":
        threading.Thread(target=warm_all, daemon=True).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
