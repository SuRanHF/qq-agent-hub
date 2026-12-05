# -*- coding: utf-8 -*-
"""Find the chorus (副歌) of a song.

1) Ask NetEase Cloud Music for timestamped lyrics; the chorus is the block that
   repeats most often — its first occurrence is where we start.
2) If the network or the lyrics fail, fall back to audio analysis:
   loudness + self-similarity repetition.

Usage: chorus.py <audio-file> <want-seconds> [song title]
Prints: <start-second>
"""
import json
import re
import sys
import urllib.parse
import urllib.request

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/125.0 Safari/537.36")


def http_json(url, timeout=12):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": "https://music.163.com/"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", "ignore"))


def clean_title(text):
    text = re.sub(r"[【\[（(].*?[】\]）)]", " ", text or "")
    text = re.sub(r"(无损|音质|动态歌词|歌詞|Lyrics|lyrics|MV|官方|高清|完整版|Hi-?Res)", " ", text)
    text = re.sub(r"[-_|/]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def netease_lyrics(title, audio_dur=None):
    q = urllib.parse.quote(title)
    data = http_json(f"https://music.163.com/api/search/get?s={q}&type=1&limit=8")
    songs = ((data.get("result") or {}).get("songs") or [])
    if not songs:
        return None, None
    # 同名版本一大堆（变速/DJ/伴奏/翻自…），用「时长接近度 + 标题干净度」综合挑
    bad_words = re.compile(r"(变速|加速|慢速|DJ|Remix|remix|伴奏|纯音乐|片段|铃声|钢琴|八音盒|1\.\d+x)")

    query_norm = re.sub(r"[\s\W_]+", "", title or "")

    def score(song):
        dur_s = (song.get("duration") or 0) / 1000.0
        dur_pen = 0.0
        if audio_dur and audio_dur > 120:
            # 长音源时，总时长是最靠谱的指纹（各版本编曲/节奏差别很大）
            dur_pen = min(120.0, abs(dur_s - audio_dur)) * 3.0
        name = song.get("name") or ""
        artists = " ".join(a.get("name", "") for a in (song.get("artists") or []))
        text_pen = 40.0 if bad_words.search(name + " " + artists) else 0.0
        name_norm = re.sub(r"[\s\W_]+", "", name)
        # 只轻度惩罚装饰性副标题，别把正常版本挤掉
        extra = max(0, len(name_norm) - max(3, len(query_norm)))
        name_pen = min(8.0, extra * 0.6)
        # 查询里提到的歌手要出现在歌手字段里
        artist_pen = 0.0
        for token in (title or "").split():
            if len(token) >= 2 and token not in artists and token not in name:
                artist_pen += 4.0
        return dur_pen + text_pen + name_pen + artist_pen

    songs = sorted(songs, key=score)
    for song in songs[:3]:
        sid = song.get("id")
        name = song.get("name") or ""
        if not sid:
            continue
        try:
            lyr = http_json(f"https://music.163.com/api/song/lyric?id={sid}&lv=-1&kv=-1&tv=-1")
        except Exception:
            continue
        raw = (lyr.get("lrc") or {}).get("lyric") or ""
        if raw.strip():
            return name, raw
    return None, None


def parse_lrc(raw):
    lines = []
    for ln in raw.splitlines():
        for mm, ss, text in re.findall(r"\[(\d{1,2}):(\d{1,2}(?:\.\d+)?)\]([^\[]*)", ln):
            text = text.strip()
            if not text:
                continue
            sec = int(mm) * 60 + float(ss)
            lines.append((sec, text))
    lines.sort(key=lambda x: x[0])
    # drop credits-ish lines
    skip = re.compile(r"(作词|作曲|编曲|制作|混音|母带|吉他|贝斯|鼓|和声|录音|监制|出品|发行|OP|SP|词|曲)")
    out = []
    for sec, text in lines:
        if skip.search(text) and len(text) < 30:
            continue
        out.append((sec, text))
    return out


def chorus_start(lines):
    """Return (start_second, block_lines) for the most repeated block."""
    if len(lines) < 8:
        return None
    blocks, current = [], []
    for i, (sec, text) in enumerate(lines):
        gap = sec - lines[i - 1][0] if i else 0
        if current and (gap > 6 or len(current) >= 8):
            blocks.append(current)
            current = []
        current.append((sec, text))
    if current:
        blocks.append(current)

    def norm(t):
        return re.sub(r"[\s，。！？、,.!?~～\-—…“”\"'()（）]", "", t)

    keys = ["|".join(norm(t) for _, t in b[:4]) for b in blocks]
    best, best_count, best_len = None, 1, 0
    for i, b in enumerate(blocks):
        count = sum(1 for k in keys if k == keys[i])
        # a chorus repeats AND is reasonably long
        if count >= 2 and (count, len(b)) > (best_count, best_len):
            best, best_count, best_len = i, count, len(b)
    if best is None:
        # nothing repeats: take the block with the most energy proxy (longest, not first/last)
        cand = sorted(range(1, max(1, len(blocks) - 1)), key=lambda i: -len(blocks[i]))
        if not cand:
            return None
        best = cand[0]
    return blocks[best][0][0], blocks[best]


def snap_to_energy(path, guess, span=6.0):
    """歌词时间戳来自另一个录音版本时会有偏差：在 ±span 秒内对齐到最强的人声起点。"""
    try:
        import numpy as np
        import librosa

        y, sr = librosa.load(path, sr=22050, mono=True)
        hop = int(sr * 0.1)
        rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=hop)[0]
        t = np.arange(len(rms)) * 0.1
        lo, hi = max(0.0, guess - span), guess + span
        mask = (t >= lo) & (t <= hi)
        if not mask.any():
            return guess
        # 能量跃升：当前帧相对前 2 秒的提升
        d = rms - np.roll(rms, 20)
        d[:20] = 0
        d[~mask] = -1e9
        idx = int(np.argmax(d))
        return float(t[idx])
    except Exception:
        return guess


def audio_fallback(path, want):
    import numpy as np
    import librosa

    y, sr = librosa.load(path, sr=22050, mono=True)
    dur = len(y) / sr
    hop = int(sr * 0.25)
    rms = librosa.feature.rms(y=y, frame_length=2048, hop_length=hop)[0]
    wf = max(1, int(round(want / 0.25)))
    if wf >= len(rms):
        return 0
    win = np.convolve(rms, np.ones(wf) / wf, mode="valid")
    starts = np.arange(len(win)) * 0.25
    lo = dur * 0.08
    hi = max(lo, dur - want - 1)
    mask = (starts >= lo) & (starts <= hi)
    if not mask.any():
        mask = np.ones(len(starts), dtype=bool)
    score = np.where(mask, win, -1)
    return int(round(starts[int(np.argmax(score))]))


def main():
    audio, want = sys.argv[1], float(sys.argv[2])
    title = clean_title(sys.argv[3] if len(sys.argv) > 3 else "")
    dur = None
    try:
        import librosa
        dur = float(librosa.get_duration(path=audio))
    except Exception:
        dur = None

    if title:
        try:
            name, raw = netease_lyrics(title, dur)
            if raw:
                lines = parse_lrc(raw)
                got = chorus_start(lines)
                if got:
                    start, block = got
                    start = snap_to_energy(audio, start)
                    print(f"[chorus] netease '{name}': start={int(start)}s block={block[0][1][:18]!r}", file=sys.stderr)
                    print(int(start))
                    return
        except Exception as exc:
            print(f"[chorus] lyrics failed: {exc}", file=sys.stderr)
    start = audio_fallback(audio, want)
    print(f"[chorus] audio fallback: start={start}s", file=sys.stderr)
    print(int(start))


if __name__ == "__main__":
    main()
