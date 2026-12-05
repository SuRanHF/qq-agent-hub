// 唱歌 / AI 翻唱 MCP server（stdio）。由 DSH 的 MCP 客户端 spawn。
//
// 目标：她说「给我唱《XXX》」时，自己能完成
//   联网找歌 → 下载音源 → 截最多 60 秒 → （后续）人声分离 + RVC 换成她的音色 → 放进语音库 → qq_send_voice 发出去。
//
// 当前阶段：
//   - sing_search / sing_cover(mode=original)：只用 yt-dlp + ffmpeg，已经可用。
//   - mode=ai（真·翻唱）：需要 <机器人目录>\sing\venv 里的 torch/demucs/RVC 与她的声音模型，
//     缺哪样就在错误里点名，不静默降级成原唱。
//
// 设计约束（与 android / video 两个 server 一致）：
// - 只写 sing/work 与语音库目录，不碰其它本机文件。
// - 下载一律走 yt-dlp（B站优先，YouTube 兜底），不自己拼流媒体地址。
// - 产出文件名固定 sing- 前缀 + 清理过的标题，方便她在语音库里认。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const exec = promisify(execFile);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = (() => {
  if (process.env.DSH_QQ_ROOT) return path.resolve(process.env.DSH_QQ_ROOT);
  return path.resolve(__dirname, '..', '..');
})();
const SING_DIR = (() => {
  if (process.env.SING_DIR) return path.resolve(process.env.SING_DIR);
  const rootSing = path.join(ROOT, 'sing');
  if (fs.existsSync(rootSing)) return rootSing;
  return path.resolve(__dirname, '..', 'python');
})();
const WORK_DIR = path.join(SING_DIR, 'work');
const VENV_DIR = path.join(SING_DIR, 'venv');
const VENV_PY = process.platform === 'win32'
  ? path.join(VENV_DIR, 'Scripts', 'python.exe')
  : path.join(VENV_DIR, 'bin', 'python');
const RVC_DIR = path.join(SING_DIR, 'rvc_cli');
const COVER_SCRIPT = path.join(SING_DIR, 'cover.py');

// ── 缓存：同一首歌 + 同一段 + 同一套参数，直接复用上次的成品 ──
const CACHE_DIR = process.env.SING_CACHE_DIR || path.join(ROOT, 'data', 'sing-cache');
const CACHE_TTL_MS = Number(process.env.SING_CACHE_TTL_HOURS || 168) * 3600_000; // 默认 7 天

function cacheKey(parts) {
  const norm = JSON.stringify({
    // song 必须进钥匙：只按秒数/模式取缓存会把上一首的成品当成这一首发出去
    song: String(parts.song || '').trim().toLowerCase(),
    url: parts.url || '',
    title: String(parts.title || '').trim().toLowerCase(),
    mode: parts.mode || '',
    seconds: parts.seconds ?? null,
    start: parts.start ?? null,
    pitch: parts.pitch ?? null,
    voice: parts.voice || '',
    plan: parts.plan || null,
    // 混音风格进钥匙：换了混法，旧缓存（人声被伴奏盖住的那版）不能再拿出来发
    mix: parts.mix || '',
    engine: 'v4',
  });
  return crypto.createHash('sha1').update(norm).digest('hex').slice(0, 16);
}

function cacheLookup(key) {
  try {
    const metaFile = path.join(CACHE_DIR, key + '.json');
    if (!fs.existsSync(metaFile)) return null;
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    if (!meta.file || !fs.existsSync(meta.file)) return null;
    if (Date.now() - Number(meta.at || 0) > CACHE_TTL_MS) return null;
    return meta;
  } catch {
    return null;
  }
}

function cacheStore(key, meta) {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    fs.writeFileSync(path.join(CACHE_DIR, key + '.json'), JSON.stringify({ ...meta, at: Date.now() }, null, 2));
  } catch (e) {
    console.warn('[sing] cache write failed: ' + String(e && e.message || e).slice(0, 120));
  }
}
const AI_VOICE_MODEL = path.join(SING_DIR, 'model', `${process.env.SING_VOICE_MODEL || 'default'}.pth`);
const DEMUCS_MODEL = 'htdemucs';
// 自动变调判据（见 python/pitch-shift.py 头部注释）
const PITCH_SCRIPT = path.join(SING_DIR, 'pitch-shift.py');
// 母带链与控制面板的生产设置
const MASTER_SCRIPT = path.join(SING_DIR, 'master.py');
const PANEL_SETTINGS = path.join(SING_DIR, 'panel', 'settings.json');

/**
 * 读控制面板的生产设置。面板可能没装、进程可能没起，所以一律容错：
 * 读不到就返回 {}，调用方按默认值（自动变调开、母带链开）处理。
 */
function readPanelSettings() {
  try {
    const j = JSON.parse(fs.readFileSync(PANEL_SETTINGS, 'utf8'));
    return j && typeof j === 'object' ? j : {};
  } catch {
    return {};
  }
}
// karaoke 人声分离（mel-band-roformer-karaoke 权重）：
// 会把伴唱/和声一起从伴奏里剥掉，比 demucs 干净。权重不在就自动退回 demucs。
const SEP_ROFORMER = path.join(SING_DIR, 'sep-roformer.py');
const SEP_ROFORMER_WEIGHTS = path.join(SING_DIR, 'sep', 'mel-band-roformer-karaoke', 'mel_band_roformer_karaoke_becruily.ckpt');
const YTDLP = process.env.DSH_YTDLP || path.join(ROOT, 'video', 'venv', 'Scripts', 'yt-dlp.exe');

function resolveMediaBins() {
  const dirs = [];
  const addDir = (d) => {
    if (!d) return;
    const norm = path.resolve(d);
    if (!dirs.includes(norm) && fs.existsSync(norm)) dirs.push(norm);
  };
  if (process.env.DSH_FFMPEG && fs.existsSync(process.env.DSH_FFMPEG)) addDir(path.dirname(process.env.DSH_FFMPEG));
  addDir(path.join(ROOT, 'video', 'bin'));
  for (const p of String(process.env.PATH || '').split(path.delimiter)) addDir(p);
  if (process.env.LOCALAPPDATA) {
    addDir(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links'));
    const pkgRoot = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
    try {
      for (const entry of fs.readdirSync(pkgRoot)) {
        if (!/ffmpeg/i.test(entry)) continue;
        const base = path.join(pkgRoot, entry);
        for (const sub of fs.readdirSync(base)) addDir(path.join(base, sub, 'bin'));
      }
    } catch {}
  }

  const exe = process.platform === 'win32' ? '.exe' : '';
  const has = (d, name) => fs.existsSync(path.join(d, name + exe));
  const pairDir = dirs.find((d) => has(d, 'ffmpeg') && has(d, 'ffprobe')) || null;
  const ffmpegDir = dirs.find((d) => has(d, 'ffmpeg')) || null;
  const ffprobeDir = dirs.find((d) => has(d, 'ffprobe')) || null;
  const ffmpeg = pairDir
    ? path.join(pairDir, 'ffmpeg' + exe)
    : (process.env.DSH_FFMPEG && fs.existsSync(process.env.DSH_FFMPEG)
        ? process.env.DSH_FFMPEG
        : (ffmpegDir ? path.join(ffmpegDir, 'ffmpeg' + exe) : path.join(ROOT, 'video', 'bin', 'ffmpeg' + exe)));
  const ffprobe = pairDir
    ? path.join(pairDir, 'ffprobe' + exe)
    : (ffprobeDir ? path.join(ffprobeDir, 'ffprobe' + exe) : '');
  const extraPath = [...new Set([pairDir, ffmpegDir, ffprobeDir].filter(Boolean))];
  if (extraPath.length) {
    process.env.PATH = [...extraPath, process.env.PATH || ''].filter(Boolean).join(path.delimiter);
  }
  return { ffmpeg, ffprobe, pairDir };
}

const { ffmpeg: FFMPEG, ffprobe: FFPROBE, pairDir: FFMPEG_LOCATION } = resolveMediaBins();
/**
 * 实际怎么跑 yt-dlp：优先用独立 exe（老布局 video\venv\Scripts\yt-dlp.exe），
 * 没这个 exe 就退回 venv 里的 python -m yt_dlp（pip 装的模块）。
 */
const YTDLP_RUN = (() => {
  if (fs.existsSync(YTDLP)) return { exe: YTDLP, pre: [], desc: YTDLP };
  if (fs.existsSync(VENV_PY)) return { exe: VENV_PY, pre: ['-m', 'yt_dlp'], desc: VENV_PY + ' -m yt_dlp' };
  return { exe: YTDLP, pre: [], desc: YTDLP };
})();
const MAX_SECONDS = 240;
// HuggingFace 这台机器经常解析失败；demucs 走本地缓存，别让它联网重拉
process.env.HF_HUB_OFFLINE = '1';
process.env.TRANSFORMERS_OFFLINE = '1';
/** 不传 seconds 时的默认长度；上限仍是 MAX_SECONDS。 */
const DEFAULT_SECONDS = 30;

function readConfig() {
  try {
    let text = fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8');
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function voiceDir() {
  const cfg = readConfig();
  const dir = String(cfg.socialV2?.voice?.dir || 'audio');
  return path.isAbsolute(dir) ? dir : path.join(ROOT, dir);
}

async function run(file, args, opts = {}) {
  try {
    const { stdout, stderr } = await exec(file, args, {
      timeout: opts.timeout ?? 120_000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
      ...opts,
    });
    return String(stdout ?? '');
  } catch (error) {
    const detail = String(error?.stderr ?? '').trim().split(/\r?\n/).slice(-3).join(' | ');
    throw new Error(`${path.basename(file)} 执行失败：${error?.message ?? error}${detail ? `（${detail}）` : ''}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 标题/文件名清理：保留中英文数字，其它压成 -，限长 40。 */
function slugify(text) {
  return String(text ?? '')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/[^\p{Script=Han}\p{L}\p{N}._ -]+/gu, ' ')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40) || 'song';
}

function stamp() {
  return new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

/** 语音库里不重名的目标路径。 */
function uniqueVoicePath(name) {
  const dir = voiceDir();
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let candidate = path.join(dir, name);
  let i = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base}-${i}${ext}`);
    i += 1;
  }
  return candidate;
}

/**
 * 用 yt-dlp 搜歌。B站优先（中文歌命中率最高），失败再退 YouTube。
 * @returns {Promise<{title:string,url:string,duration?:number,source:string,uploader?:string}[]>}
 */
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';

function stripTags(text) {
  return String(text ?? '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').trim();
}

/** "1:57" / "61:8" / "1:02:03" → 秒。 */
function parseClock(text) {
  const parts = String(text ?? '').split(':');
  if (!parts.length || parts.some((p) => p === '' || Number.isNaN(Number(p)))) return undefined;
  return parts.reduce((acc, p) => acc * 60 + Number(p), 0);
}

/**
 * B站公开搜索接口（不需要 cookie）。
 * yt-dlp 的 bilisearch 走的是网页搜索，容易被 412 反爬；这个接口更适合当主搜索源。
 */
async function searchBilibili(query, limit) {
  const url = `https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword=${encodeURIComponent(query)}&page=1`;
  const res = await fetch(url, {
    headers: { 'user-agent': UA, referer: 'https://www.bilibili.com/' },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`B站搜索接口 HTTP ${res.status}`);
  const data = await res.json();
  if (data?.code !== 0) throw new Error(`B站搜索接口 code=${data?.code} ${data?.message ?? ''}`);
  return (data?.data?.result ?? [])
    .slice(0, limit)
    .map((item) => ({
      title: stripTags(item.title),
      url: `https://www.bilibili.com/video/${item.bvid}`,
      duration: parseClock(item.duration),
      uploader: item.author ? stripTags(item.author) : undefined,
      source: 'bilibili',
    }))
    .filter((item) => item.title && item.url);
}

const STUDIO_BOOST_RE = /(?:官方|原唱|原版|录音室|专辑|hi-?res|无损|flac|动态歌词|歌词版?|lyrics|official|mv)/i;
const NOISY_RULES = [
  { re: /(?:录音棚.{0,5}听|大声听|云试听|音响|音箱|试音|试听室|外放|沉浸式|8d|3d环绕)/i, allow: /(?:录音棚|大声听|外放|音响|音箱|8d|3d)/i, penalty: -140 },
  { re: /(?:演唱会|音乐节|现场版?|饭拍|直拍|\blive\b)/i, allow: /(?:live|现场|演唱会|音乐节)/i, penalty: -120 },
  { re: /(?:清唱|伴奏|纯音乐|无人声|消音|卡拉\s*ok(?!字幕)|\bktv\b(?!字幕))/i, allow: /(?:清唱|伴奏|纯音乐|ktv|卡拉)/i, penalty: -120 },
  { re: /(?:ai\s*翻唱|翻唱|\bcover\b|弹唱|吉他版|钢琴版|二胡|唢呐|鬼畜|恶搞)/i, allow: /(?:翻唱|cover|弹唱|钢琴|吉他|鬼畜)/i, penalty: -110 },
  { re: /(?:串烧|合集|合辑|盘点|剪辑|教学|教程|倍速|0\.[789]x|1\.[12]x|dj版|慢摇|reaction)/i, allow: /(?:串烧|合集|教学|倍速|dj|慢摇)/i, penalty: -115 },
];

/** 给搜歌候选打分，剔除录音棚外放、现场/live、翻唱/串烧/教学等劣质音源。 */
export function scoreSongCandidate(item, query = '', index = 0) {
  const title = String(item?.title ?? '');
  const q = String(query ?? '');
  let score = Math.max(0, 14 - index) * 1.5;

  for (const rule of NOISY_RULES) {
    if (rule.re.test(title) && !rule.allow.test(q)) score += rule.penalty;
  }
  if (STUDIO_BOOST_RE.test(title)) score += 25;

  const qTokens = q.replace(/[《》「」"'()（）]/g, ' ').trim().split(/\s+/).filter((t) => t.length >= 2);
  const tLow = title.toLowerCase();
  if (qTokens.some((t) => tLow.includes(t.toLowerCase()))) score += 20;

  const dur = Number(item?.duration);
  if (Number.isFinite(dur) && dur > 0) {
    if (dur >= 110 && dur <= 350) score += 30;
    else if (dur < 60) score -= 90;
    else if (dur < 105) score -= 25;
    else if (dur > 480) score -= 110;
  }
  return score;
}

async function searchSongs(query, limit = 5) {
  const fetchLimit = Math.max(limit, 12);
  const rank = (list) => [...list]
    .map((item, idx) => ({ item, score: scoreSongCandidate(item, query, idx) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.item);

  const errors = [];
  try {
    const hits = await searchBilibili(query, fetchLimit);
    if (hits.length) return rank(hits);
  } catch (error) {
    errors.push(`bilibili-api: ${error?.message ?? error}`);
  }
  const attempts = [
    { prefix: `bilisearch${fetchLimit}:`, source: 'bilibili' },
    { prefix: `ytsearch${fetchLimit}:`, source: 'youtube' },
  ];
  for (const attempt of attempts) {
    try {
      // 不用 --flat-playlist：B站搜索的扁平结果只有链接、没有标题和时长。
      const out = await run(YTDLP_RUN.exe, [...YTDLP_RUN.pre,
        '--no-warnings', '--ignore-errors', '-J',
        `${attempt.prefix}${query}`,
      ], { timeout: 120_000 });
      const doc = JSON.parse(out);
      const entries = (doc.entries ?? []).filter(Boolean).map((e) => ({
        title: String(e.fulltitle ?? e.title ?? '').trim(),
        url: String(e.webpage_url ?? e.url ?? '').trim(),
        duration: Number.isFinite(Number(e.duration)) ? Number(e.duration) : undefined,
        uploader: e.uploader ? String(e.uploader) : undefined,
        source: attempt.source,
      })).filter((e) => e.url);
      if (entries.length) return rank(entries);
    } catch (error) {
      errors.push(`${attempt.source}: ${error?.message ?? error}`);
    }
  }
  throw new Error(`搜索失败：${errors.join(' / ') || '没有结果'}`);
}

/** 下载最佳音轨并转成 wav（只保留音频，不带视频）。 */
async function downloadAudio(url, outBase) {
  await fsp.mkdir(WORK_DIR, { recursive: true });
  const args = [...YTDLP_RUN.pre,
    '--no-warnings', '--ignore-errors',
    '-f', 'bestaudio/best',
    // 解码成 wav，不再转成中等质量 mp3（--audio-quality 5）：多一次有损编码，分离出来的人声就多一层「水声」。
    // 不直接留 m4a/opus：找副歌的 Python 脚本用 soundfile 读，那两种格式它读不了。
    '-x', '--audio-format', 'wav',
    ...(FFMPEG_LOCATION ? ['--ffmpeg-location', FFMPEG_LOCATION] : []),
    '-o', `${outBase}.%(ext)s`,
    '--no-playlist',
    url,
  ];
  let ytErr = null;
  try {
    await run(YTDLP_RUN.exe, args, { timeout: 300_000 });
  } catch (err) {
    ytErr = err;
  }
  const wav = `${outBase}.wav`;
  if (fs.existsSync(wav) && fs.statSync(wav).size > 1024) return wav;
  for (const ext of ['mp3', 'm4a', 'webm', 'opus', 'aac', 'flac', 'ogg']) {
    const candidate = `${outBase}.${ext}`;
    if (!fs.existsSync(candidate) || fs.statSync(candidate).size <= 1024) continue;
    // 如果 yt-dlp 因缺 ffprobe 等原因没完成转码但源码已落地，直接用 ffmpeg 转成 wav
    await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', candidate, '-ar', '44100', '-ac', '2', wav], { timeout: 120_000 });
    await fsp.unlink(candidate).catch(() => {});
    if (fs.existsSync(wav) && fs.statSync(wav).size > 1024) return wav;
  }
  if (ytErr) throw ytErr;
  throw new Error('下载完成但没找到音频文件');
}

/** 截一段。[start, start+seconds)，统一转 44.1k 立体声 mp3。 */
async function cutSegment(srcFile, outFile, startSeconds, seconds) {
  await fsp.mkdir(path.dirname(outFile), { recursive: true });
  await run(FFMPEG, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-ss', String(Math.max(0, startSeconds)),
    '-t', String(seconds),
    '-i', srcFile,
    '-ar', '44100', '-ac', '2', '-b:a', '192k',
    outFile,
  ], { timeout: 120_000 });
  if (!fs.existsSync(outFile) || fs.statSync(outFile).size < 1024) throw new Error('裁剪失败：输出为空');
  return outFile;
}

/** demucs 跑在哪个设备：有 CUDA 用 CUDA，没有就退 CPU（结果缓存，只探测一次）。
 *  以前这里写死 -d cuda，装到没有 NVIDIA 的机器上 AI 翻唱会直接失败。 */
let demucsDeviceCache = null;
async function demucsDevice() {
  const forced = String(process.env.DEMUCS_DEVICE || '').trim();
  if (forced) return forced;
  if (demucsDeviceCache) return demucsDeviceCache;
  try {
    const out = await run(VENV_PY, ['-c', 'import torch;print("cuda" if torch.cuda.is_available() else "cpu")'], { timeout: 60_000 });
    demucsDeviceCache = out.includes('cuda') ? 'cuda' : 'cpu';
  } catch {
    demucsDeviceCache = 'cpu';
  }
  return demucsDeviceCache;
}

/** 人声/伴奏分离（demucs）。返回 { vocals, instrumental }。 */
async function separateVocals(inputWav, workDir) {
  const base = path.basename(inputWav, path.extname(inputWav));

  // ① 首选 karaoke roformer（独立进程，权重不在或失败就往下走）
  if (process.env.SING_SEPARATOR !== 'demucs'
      && fs.existsSync(SEP_ROFORMER) && fs.existsSync(SEP_ROFORMER_WEIGHTS)) {
    const outDir = path.join(workDir, 'roformer', base);
    try {
      await run(VENV_PY, [SEP_ROFORMER, inputWav, outDir], { timeout: 1_800_000 });
      const vocals = path.join(outDir, 'vocals.wav');
      const instrumental = path.join(outDir, 'no_vocals.wav');
      if (fs.existsSync(vocals) && fs.existsSync(instrumental)
          && fs.statSync(vocals).size > 1024 && fs.statSync(instrumental).size > 1024) {
        return { vocals, instrumental, separator: 'roformer' };
      }
      console.warn('[sing] roformer 没产出文件，退回 demucs');
    } catch (e) {
      console.warn('[sing] roformer 失败，退回 demucs：' + String(e && e.message || e).slice(0, 200));
    }
  }

  // ② 兜底 demucs（装 accept 了没权重 / 分离器出错时）
  const outDir = path.join(workDir, 'demucs');
  const device = await demucsDevice();
  await run(VENV_PY, ['-m', 'demucs', '-n', DEMUCS_MODEL, '--two-stems=vocals', '-d', device, '-o', outDir, inputWav], { timeout: 1_800_000 });
  const vocals = path.join(outDir, DEMUCS_MODEL, base, 'vocals.wav');
  const instrumental = path.join(outDir, DEMUCS_MODEL, base, 'no_vocals.wav');
  if (!fs.existsSync(vocals) || !fs.existsSync(instrumental)) throw new Error('人声分离失败：没有生成 vocals / no_vocals');
  return { vocals, instrumental, separator: 'demucs' };
}

/** 用她的音色跑 RVC 转换。 */
/**
 * 决定变调几个半音（把原曲人声搬到模型唱得舒服的音域）。
 *
 * 使用语音基频分析脚本判定变调半音（见 pitch-shift.py）：
 *   · 检测上限 1300Hz（旧的 600 会把女高音折成低八度，读数错→变调方向反）
 *   · 锚点 310Hz（训练素材「唱歌」的中位音高），12*log2(310/f0)
 *   · p95 与 780Hz 天花板再压一次，最多 -3 个半音
 *   · 夹 +8/-8，不足 4 个半音不动
 * 实测《十年》：旧判据 +4（287Hz，离舒适区还差 20Hz），新判据 +6。
 * 脚本不在或出错时自动退回下面的 parselmouth 旧实现。
 */
async function detectPitchShift(vocalsWav) {
  // ⓪ 面板把「自动变调」关了就用手动值（settings.pitch，就是试听那个滑块的数）
  const panel = readPanelSettings();
  if (panel.autoPitch === false) {
    const manual = Math.round(Number(panel.pitch) || 0);
    return { shift: Math.max(-24, Math.min(24, manual)), hz: null, p95: null, how: 'manual' };
  }

  // ① 首选 pitch-shift.py 判据（310Hz 锚点 + 1300Hz 检测上限 + 780Hz 天花板）
  if (fs.existsSync(PITCH_SCRIPT)) {
    try {
      const out = await run(VENV_PY, [PITCH_SCRIPT, vocalsWav], { timeout: 180_000 });
      const line = String(out).split('\n').map((s) => s.trim()).filter((s) => s.startsWith('{')).pop();
      if (line) {
        const j = JSON.parse(line);
        if (Number.isFinite(j.shift)) {
          return { shift: j.shift, hz: Number.isFinite(j.hz) ? j.hz : null, p95: Number.isFinite(j.p95) ? j.p95 : null, how: 'analyzer' };
        }
      }
      console.warn('[sing] pitch-shift.py 没给出可用结果，退回旧判据');
    } catch (e) {
      console.warn('[sing] pitch-shift.py 失败，退回旧判据：' + String(e && e.message || e).slice(0, 160));
    }
  }

  // ② 兜底：旧的 parselmouth 判据
  const code = [
    'import numpy as np, soundfile as sf, parselmouth, sys',
    'a, sr = sf.read(sys.argv[1], dtype="float32")',
    'if a.ndim > 1: a = a.mean(axis=1)',
    'snd = parselmouth.Sound(a, sampling_frequency=sr)',
    'pit = snd.to_pitch(time_step=0.01, pitch_floor=60, pitch_ceiling=600)',
    'v = pit.selected_array["frequency"]',
    'v = v[v > 0]',
    'print("%.1f %.1f" % (float(np.median(v)), float(np.percentile(v, 95))) if len(v) else "0 0")',
  ].join('\n');
  try {
    const out = await run(VENV_PY, ['-c', code, vocalsWav], { timeout: 120_000 });
    const tail = String(out).trim().split('\n').pop().trim().split(/\s+/).map(Number);
    const hz = tail[0];
    const p95 = tail[1];
    if (!Number.isFinite(hz) || hz <= 0) return { shift: 0, hz: null };
    // 将中位音高约束在舒适音区（270~320Hz）内：
    // 2026-10-29 实测《等你下课》干声中位 203Hz，旧区间 200~320 算出变调 = 0，
    // 等于让女声模型压着男声的调硬唱，听感就是"烟嗓"。下限提到 270 后
    // 这类歌自动升 4~5 个半音；女声歌（320Hz 以上）照旧只降几个半音。
    const target = Math.min(320, Math.max(270, hz));
    let shift = Math.max(-12, Math.min(12, Math.round(12 * Math.log2(target / hz))));
    // 音域护栏：高音（p95）抬过 620Hz 后 RVC 极易破音/唱乱，逐步降调直到落回范围内
    if (Number.isFinite(p95) && p95 > 0) {
      while (shift > -12 && p95 * Math.pow(2, shift / 12) > 480) shift -= 1;
    }
    return { shift, hz, p95 };
  } catch {
    return { shift: 0, hz: null };
  }
}

/**
 * 唱歌音色配置：字段 voiceModel。
 * 优先级：SING_VOICE_CONFIG > $DSH_QQ_HOME/sing-voice.json > sing/voice-config.json
 * 三个 bot 共用一个 sing 目录，靠这层让「各自唱各自的嗓子」。
 */
function singConfigPath() {
  if (process.env.SING_VOICE_CONFIG) return process.env.SING_VOICE_CONFIG;
  const home = process.env.DSH_QQ_HOME;
  if (home) {
    const own = path.join(home, 'sing-voice.json');
    if (fs.existsSync(own)) return own;
  }
  return path.join(SING_DIR, 'voice-config.json');
}

function readSingConfig() {
  try {
    const f = singConfigPath();
    if (!fs.existsSync(f)) return {};
    const j = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''));
    return j && typeof j === 'object' ? j : {};
  } catch {
    return {};
  }
}
function modelPath(name) { return path.join(SING_DIR, 'model', name + '.pth'); }

/**
 * 每次转换都重新读 voice-config.json —— 面板上切换音色后立即生效，不用重启 MCP。
 * （以前是在进程启动时读一次，改了配置得重启整个 DSH 才认。）
 * 配置里指定了模型但文件未装时自动回落到首个可用模型，避免整首歌失败。
 */
function resolveSingVoice() {
  const conf = readSingConfig();
  const want = process.env.SING_VOICE_MODEL || conf.voiceModel || 'default';
  if (fs.existsSync(modelPath(want))) return { voice: want };
  try {
    const dir = path.join(SING_DIR, 'model');
    if (fs.existsSync(dir)) {
      const first = fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith('.pth'));
      if (first) return { voice: first.slice(0, -4) };
    }
  } catch {}
  return { voice: want };
}

function indexFileSizeBytes(voiceName) {
  if (!voiceName) return 0;
  try {
    const p = path.join(SING_DIR, 'model', voiceName + '.index');
    return fs.existsSync(p) ? fs.statSync(p).size : 0;
  } catch {
    return 0;
  }
}

/**
 * 每首歌开唱前先“体检”，结合音域、模型索引体量（<50MB 小说话模型防止高 index 爆电音）给 RVC 参数：
 * index_rate：越高越像训练音色但更平、更金属；protect：越高越保留源音频的辅音与气息。
 */
export function planVoiceParams({ hz, p95, shift, voice, indexBytes } = {}) {
  const low = Number.isFinite(hz) && hz > 0 ? hz < 200 : false;      // 典型男声
  const mid = Number.isFinite(hz) && hz > 0 ? hz < 240 : false;      // 偏低（男高音/女低音）
  const highFemale = Number.isFinite(hz) && hz > 330;                // 偏亮高女声（易触发说话底模金属谐波）
  const bigJump = Math.abs(Number(shift) || 0) >= 8;
  const shiftedP95 = Number.isFinite(p95) && p95 > 0 ? p95 * Math.pow(2, (shift || 0) / 12) : 0;
  const veryHigh = shiftedP95 > 700;
  const bytes = Number.isFinite(Number(indexBytes)) ? Number(indexBytes) : indexFileSizeBytes(voice);
  const compactIndex = !bytes || bytes < 50 * 1024 * 1024;

  let indexRate = 0.56;
  let protect = 0.35;
  let volume = 0.95;
  const notes = [];

  if (low) {
    indexRate = 0.42; protect = 0.50; volume = 0.72;
    notes.push('男声音域(<200Hz)：降索引、抬保留，压电音');
  } else if (mid) {
    indexRate = 0.48; protect = 0.44; volume = 0.85;
    notes.push('偏低音域(<240Hz)：参数折中');
  }
  if (compactIndex) {
    indexRate = Math.min(indexRate, 0.30);
    protect = Math.max(protect, 0.46);
    volume = Math.min(volume, 0.88);
    notes.push('小体量/纯说话索引(<50MB)：大幅降 index 抬 protect 压金属电音');
  }
  if (highFemale || shiftedP95 > 560) {
    indexRate = Math.min(indexRate, compactIndex ? 0.26 : 0.45);
    protect = Math.max(protect, 0.44);
    notes.push('高女声音区(>330Hz)：温和降索引保气息自然度');
  }
  if (bigJump) {
    indexRate = Math.min(indexRate, compactIndex ? 0.25 : 0.40);
    protect = Math.max(protect, 0.52);
    notes.push('变调跨度 ≥8 半音：进一步压金属感');
  }
  if (veryHigh) {
    indexRate = Math.min(indexRate, compactIndex ? 0.22 : 0.38);
    protect = Math.max(protect, 0.55);
    notes.push('高音区顶到 700Hz 以上：保守处理，防破音');
  }

  return {
    indexRate: Number(indexRate.toFixed(2)),
    protect: Number(protect.toFixed(2)),
    volume: Number(volume.toFixed(2)),
    compactIndex,
    register: low ? 'male' : mid ? 'low' : 'female',
    notes,
  };
}

/** 单段 RVC：用指定模型转一次。cover.py 的参数是 src dst pitch f0_method [split] model */
async function convertOnce(inputWav, outWav, pitch, modelName, split, plan) {
  if (!fs.existsSync(COVER_SCRIPT)) throw new Error('缺少 RVC 驱动脚本 sing/cover.py');
  if (!fs.existsSync(modelPath(modelName))) throw new Error('缺少模型 sing/model/' + modelName + '.pth');
  const args = [COVER_SCRIPT, inputWav, outWav, String(pitch), 'rmvpe', split ? 'split' : '', modelName];
  const env = {
    ...process.env,
    RVC_INDEX_RATE: String(plan?.indexRate ?? 0.62),
    RVC_PROTECT: String(plan?.protect ?? 0.30),
    RVC_VOLUME_ENVELOPE: String(plan?.volume ?? 1.0),
  };
  console.error('[sing] voice plan:', JSON.stringify(plan || {}));
  const log = await run(VENV_PY, args, { timeout: 900_000, env });
  if (!fs.existsSync(outWav) || fs.statSync(outWav).size < 1024) {
    throw new Error(`RVC 转换失败（${modelName}）：${String(log).slice(-300)}`);
  }
  return outWav;
}

/**
 * 唱歌换声：单段。源人声直接换成目标音色（伴奏另混）。
 * 2026-10-31 起取消了「唱功底座 → 音色」两段式，她的歌都走这一条。
 */
async function convertVoice(inputWav, outWav, pitch = 0, split = false, plan = null) {
  const { voice } = resolveSingVoice();
  return convertOnce(inputWav, outWav, pitch, voice, split, plan);
}

/** 把她的干声和伴奏混成一条成品。 */
async function mixTracks(vocalsWav, instrumentalWav, outFile, seconds, pitch = 0, analysisWav = '') {
  await fsp.mkdir(path.dirname(outFile), { recursive: true });
  const panel = readPanelSettings();

  // ① 首选本地母带链：人声激励（3k/2.5k）→ 压缩+混响 → 混伴奏 → 临场感高架 → -14 LUFS。
  //    比下面的 ffmpeg 链多两件事：激励补中文辅音的高频，和对伴奏做「跟调」以外的
  //    动态处理（原来的 rubberband 只移调，不碰动态）。
  if (panel.mastering !== false && fs.existsSync(MASTER_SCRIPT)) {
    try {
      // 混音风格：voice=QQ 语音条专用（默认，2026-11-11 A/B/C 盲听选定）；hifi=原来的立体声混法
      const style = panel.mixStyle === 'hifi' ? 'hifi' : 'voice';
      const out = await run(VENV_PY, [MASTER_SCRIPT, vocalsWav, instrumentalWav, outFile,
        String(Number(pitch) || 0), '--analysis', analysisWav || vocalsWav, '--style', style], { timeout: 900_000 });
      const line = String(out).split('\n').map((s) => s.trim()).filter((s) => s.startsWith('{')).pop();
      let info = null;
      try { info = line ? JSON.parse(line) : null; } catch { info = null; }
      if (fs.existsSync(outFile) && fs.statSync(outFile).size > 1024) {
        return { outFile, mastering: 'junruo', loudness: info && info.loudness_before };
      }
      console.warn('[sing] master.py 没产出文件，退回原混音');
    } catch (e) {
      console.warn('[sing] master.py 失败，退回原混音：' + String(e && e.message || e).slice(0, 160));
    }
  }

  // ② 兜底：原来的 ffmpeg 混音链
  // 人声被 RVC 变调后，伴奏必须变同样的调，否则整首跑调（低音发糊、高音刺耳)
  // 八度整倍（±12）不影响调性，可以不动伴奏。
  const semis = Number(pitch) || 0;
  const shiftInst = semis !== 0 && Math.abs(semis % 12) !== 0;
  const instPitch = shiftInst
    ? `rubberband=pitch=${Math.pow(2, semis / 12).toFixed(6)},`
    : '';
  await run(FFMPEG, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-i', vocalsWav, '-i', instrumentalWav,
    '-filter_complex',
    // 2026-10-28：整体音量偏小 —— 人声加 1.25 倍增益、混完统一做 -14 LUFS 归一，
    // 不再对单独人声先 loudnorm（那样混完又被伴奏摊薄，听起来还是小声）。
    '[0:a]highpass=f=90,deesser=i=0.35,equalizer=f=7800:width_type=o:width=1.2:g=-2.5,' +
      'acompressor=threshold=-18dB:ratio=3:attack=5:release=150,' +
      'equalizer=f=3000:width_type=o:width=2:g=2,volume=1.25[v];' +
      `[1:a]highpass=f=50,${instPitch}volume=0.55[i];` +
      '[v][i]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,' +
      'loudnorm=I=-14:TP=-1.5:LRA=11,alimiter=limit=0.97[out]',
    '-map', '[out]', '-t', String(seconds),
    '-ar', '44100', '-ac', '2', '-b:a', '192k', outFile,
  ], { timeout: 180_000 });
  if (!fs.existsSync(outFile) || fs.statSync(outFile).size < 1024) throw new Error('混音失败：输出为空');
  return { outFile, mastering: 'legacy' };
}

/** 读音频时长（秒），失败返回 null。 */
async function probeDuration(file) {
  // ffmpeg 总是把 Duration 写进 stderr，而且没有输出文件时会以非零码退出
  return await new Promise((resolve) => {
    try {
      execFile(FFMPEG, ['-hide_banner', '-i', file], { timeout: 60_000 }, (err, stdout, stderr) => {
        const text = String(stderr || '') + String(stdout || '') + String(err?.message || '');
        const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
        resolve(m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null);
      });
    } catch {
      resolve(null);
    }
  });
}

/** 环境自检：每个环节缺什么一眼能看到。 */
async function readiness() {
  const checks = {
    ytdlp: { ok: YTDLP_RUN.pre.length ? fs.existsSync(VENV_PY) : fs.existsSync(YTDLP), path: YTDLP_RUN.desc },
    ffmpeg: { ok: Boolean(FFMPEG && fs.existsSync(FFMPEG)), path: FFMPEG },
    ffprobe: { ok: Boolean(FFPROBE && fs.existsSync(FFPROBE)), path: FFPROBE },
    venv: { ok: fs.existsSync(VENV_PY), path: VENV_PY },
    torch: { ok: false, detail: '未检测' },
    demucs: { ok: false, detail: '未检测' },
    rvc: { ok: fs.existsSync(RVC_DIR), path: RVC_DIR },
    coverScript: { ok: fs.existsSync(COVER_SCRIPT), path: COVER_SCRIPT },
    voiceModel: (() => {
      const cur = modelPath(resolveSingVoice().voice);
      return { ok: fs.existsSync(cur), path: cur };
    })(),
  };
  if (checks.venv.ok) {
    try {
      const out = await run(VENV_PY, ['-c', 'import torch,sys;print(torch.__version__, torch.cuda.is_available())'], { timeout: 60_000 });
      checks.torch = { ok: true, detail: out.trim() };
    } catch (error) {
      checks.torch = { ok: false, detail: String(error?.message ?? error).slice(0, 200) };
    }
    try {
      await run(VENV_PY, ['-c', 'import demucs'], { timeout: 60_000 });
      const dev = await demucsDevice();
      checks.demucs = { ok: true, device: dev, note: dev === 'cpu' ? '没有 CUDA，分轨走 CPU，一首歌会慢很多' : '分轨走 GPU' };
    } catch (error) {
      checks.demucs = { ok: false, detail: '未安装（pip install demucs）' };
    }
  }
  return checks;
}

function json(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 1) }] };
}

function err(text) {
  return { content: [{ type: 'text', text }], isError: true };
}

const server = new McpServer({ name: 'sing', version: '0.1.0' });

server.tool(
  'sing_request',
  '想要唱歌或有人想听歌时调用！无需干等，有缓存会直接发出 QQ 语音条，新歌会自动排队在后台用你自己的专属声线翻唱完再自动发成 QQ 语音条。调完工具后你立刻自然回对方一句即可，不用再写 [唱歌:xxx]。',
  {
    song: z.string().min(1).max(80).describe('歌名，可附带歌手名（如「晴天 周杰伦」）'),
    seconds: z.number().int().min(15).max(90).optional().describe('唱多少秒，默认 30，想多唱可传 45 或 60'),
    mode: z.enum(['ai', 'original']).optional().describe('ai=用自己的专属声音翻唱（默认）；original=原唱片段'),
  },
  async ({ song, seconds, mode }) => {
    const hubUrl = String(process.env.DSH_HUB_SING_URL ?? '').trim();
    const token = String(process.env.DSH_HUB_INTERNAL_TOKEN ?? '').trim();
    const botId = String(process.env.DSH_QQ_BOT_ID ?? '').trim();
    const scope = String(process.env.DSH_QQ_SCOPE ?? '').trim();
    const ownerly = String(process.env.DSH_QQ_OWNER ?? '0') === '1';
    if (!hubUrl || !token || !botId || !scope) {
      return json({ ok: false, message: '当前不在中枢在线环境，独立测试请调用 sing_cover' });
    }
    try {
      const res = await fetch(hubUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-token': token },
        body: JSON.stringify({ botId, scope, ownerly, song, seconds, mode: mode ?? 'ai', source: 'tool' }),
        signal: AbortSignal.timeout(15_000),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) return err(`中枢点歌接口异常（HTTP ${res.status}）`);
      return json(data);
    } catch (error) {
      return err(`通知中枢唱歌失败：${error?.message ?? error}`);
    }
  },
);

server.tool(
  'sing_probe',
  '检查唱歌链路是否就绪：yt-dlp / ffmpeg / torch(CUDA) / demucs / RVC 工程 / 她的声音模型。要确认「现在能不能真翻唱」时先调这个。',
  {},
  async () => {
    try {
      return json(await readiness());
    } catch (error) {
      return err(`自检失败：${error?.message ?? error}`);
    }
  },
);

server.tool(
  'sing_search',
  '在线搜歌（B站优先，YouTube 兜底），返回候选的标题/时长/链接。想翻唱但不确定是哪一版时，先用它挑一首再调 sing_cover。',
  {
    query: z.string().min(1).max(80).describe('歌名，可带歌手（如「恋爱循环 花泽香菜」）'),
    limit: z.number().int().min(1).max(8).optional().describe('返回几条，默认 5'),
  },
  async ({ query, limit }) => {
    try {
      return json({ query, results: await searchSongs(query, limit ?? 5) });
    } catch (error) {
      return err(`搜歌失败：${error?.message ?? error}`);
    }
  },
);

server.tool(
  'sing_cover',
  '给她「唱」一段歌：联网找歌 → 下载音源 → 截取最多 4 分钟（240 秒） → 放进语音库，返回文件名（之后用 qq_send_voice 发出去）。mode=original 是原唱片段；mode=ai 是用她自己的声音翻唱（需要本地 RVC 与她的声音模型就绪，没就绪会明确报缺什么，不会偷偷退回原唱）。',
  {
    song: z.string().min(1).max(80).describe('歌名，可带歌手'),
    seconds: z.number().int().min(5).max(MAX_SECONDS).optional().describe(`截多长，最长 ${MAX_SECONDS} 秒，默认 ${DEFAULT_SECONDS}`),
    startSeconds: z.union([z.number().min(0).max(3600), z.literal('auto')]).optional().describe('从第几秒开始截。默认 auto：自动挑最有能量的一段（通常就是副歌）。已知想唱某句歌词在第几秒时才传数字'),
    mode: z.enum(['original', 'ai']).optional().describe('original=原唱片段（默认）；ai=用她的声音翻唱'),
    candidate: z.number().int().min(1).max(8).optional().describe('搜索结果里取第几个（默认 1，可用 sing_search 先看）'),
    pitch: z.number().int().min(-24).max(24).optional().describe('变调（半音）。不传则自动按人声中位音高判断（男声歌通常 +12）；一般不用手动传'),
  },
  async ({ song, seconds, startSeconds, mode, candidate, pitch }) => {
    const wantAi = mode === 'ai';
    try {
      if (wantAi) {
        const checks = await readiness();
        const missing = [];
        if (!checks.venv.ok) missing.push('Python venv（sing/venv）');
        if (!checks.torch.ok) missing.push(`PyTorch（${checks.torch.detail ?? '未安装'}）`);
        if (!checks.demucs.ok) missing.push('demucs（人声分离）');
        if (!checks.rvc.ok) missing.push('RVC 推理代码（sing/rvc_cli）');
        if (!checks.coverScript.ok) missing.push('RVC 驱动脚本（sing/cover.py）');
        if (!checks.voiceModel.ok) missing.push('声音模型（请在 sing/model/ 放入 .pth 模型）');
        if (missing.length) {
          return err(`AI 翻唱还没就绪，缺少：${missing.join('、')}。可以先用 mode=original 发原唱片段，或者让我继续把环境装完。`);
        }
      }
      const length = Math.min(seconds ?? DEFAULT_SECONDS, MAX_SECONDS);
      const { voice } = resolveSingVoice();

      // 下载前就能算出来的缓存钥匙：同一首歌、同一段、同一套参数 → 直接复用
      const ckey = cacheKey({
        song: String(song || '').trim().toLowerCase(),
        mode: wantAi ? 'ai' : 'original',
        seconds: length,
        start: typeof startSeconds === 'number' ? startSeconds : 'auto',
        pitch: typeof pitch === 'number' ? pitch : null,
        voice: wantAi ? voice : '',
        mix: wantAi ? (readPanelSettings().mixStyle === 'hifi' ? 'hifi' : 'voice') : '',
      });

      const cached = cacheLookup(ckey);
      if (cached) {
        console.error('[sing] cache hit ' + ckey);
        const outName = `sing-${slugify(cached.title || song)}${wantAi ? '-ai' : ''}-${stamp()}.mp3`;
        const copy = uniqueVoicePath(outName);
        await fsp.copyFile(cached.file, copy);
        return json({
          name: path.basename(copy),
          path: copy,
          title: cached.title || song,
          source: cached.source || 'cache',
          url: cached.url || '',
          requestedSeconds: length,
          startSeconds: cached.start ?? 0,
          mode: wantAi ? 'ai' : 'original',
          pitch: cached.pitch ?? null,
          detectedHz: cached.detectedHz ?? null,
          voicePlan: cached.voicePlan ?? null,
          cached: true,
          bytes: fs.statSync(copy).size,
          next: `用 qq_send_voice 传 voice="${path.basename(copy)}" 发出去`,
        });
      }

      const results = await searchSongs(song, 5);
      const picked = results[Math.max(0, Math.min((candidate ?? 1) - 1, results.length - 1))];
      if (!picked) throw new Error('没有搜到可用结果');
      await fsp.mkdir(WORK_DIR, { recursive: true });
      const base = path.join(WORK_DIR, `${wantAi ? 'ai' : 'src'}-${stamp()}`);
      await fsp.mkdir(base, { recursive: true });
      try {
        const downloaded = await downloadAudio(picked.url, path.join(base, 'src'));
        const total = await probeDuration(downloaded);
        const picked_start = await (async () => {
          if (typeof startSeconds === 'number') return startSeconds;
          // "auto" (default): let the audio decide where the singing part starts
          // 副歌定位：先查带时间轴的歌词（重复最多的段落 = 副歌），失败再用音频能量兜底
          for (const script of ['chorus.py', 'auto-start.py']) {
            try {
              const file = path.join(SING_DIR, script);
              if (!fs.existsSync(file)) continue;
              const args = script === 'chorus.py'
                ? [file, downloaded, String(length), picked.title || song]
                : [file, downloaded, String(length)];
              const { stdout, stderr } = await exec(VENV_PY, args, { timeout: 180000 });
              if (stderr) console.error('[sing] ' + String(stderr).trim().slice(0, 200));
              const n = parseInt(String(stdout).trim(), 10);
              if (Number.isFinite(n) && n >= 0) return n;
            } catch (e) {
              console.warn('[sing] ' + script + ' 失败：' + String(e && e.message || e).slice(0, 140));
            }
          }
          return 0;
        })();
        const start = total ? Math.min(picked_start, Math.max(0, total - length - 1)) : Math.max(0, picked_start);

        const outName = `sing-${slugify(picked.title || song)}${wantAi ? '-ai' : ''}-${stamp()}.mp3`;
        const outFile = uniqueVoicePath(outName);

        if (!wantAi) {
          await cutSegment(downloaded, outFile, start, length);
          await fsp.unlink(downloaded).catch(() => {});
          cacheStore(ckey, { file: outFile, mode: 'original', pitch: null, detectedHz: null, voicePlan: null, title: picked.title, source: picked.source, url: picked.url, start });
          return json({
            name: path.basename(outFile),
            path: outFile,
            title: picked.title,
            source: picked.source,
            url: picked.url,
            requestedSeconds: length,
            startSeconds: start,
            sourceDurationSeconds: total,
            mode: 'original',
            bytes: fs.statSync(outFile).size,
            next: `用 qq_send_voice 传 voice="${path.basename(outFile)}" 发出去`,
          });
        }

        // ── AI 翻唱：截片段 → 分离人声/伴奏 → 换成她的音色 → 混回伴奏 ──
        const clipWav = path.join(base, 'clip.wav');
        await cutSegment(downloaded, clipWav, start, length);
        await fsp.unlink(downloaded).catch(() => {});
        const separated = await separateVocals(clipWav, base);
        const { vocals, instrumental } = separated;
        const converted = path.join(base, 'vocals-ai.wav');
        let appliedPitch = pitch ?? null;
        let detectedHz = null;
        let detectedP95 = null;
        let pitchMode = 'manual';
        if (appliedPitch === null) {
          const auto = await detectPitchShift(vocals);
          appliedPitch = auto.shift;
          detectedHz = auto.hz ?? null;
          detectedP95 = auto.p95 ?? null;
          pitchMode = auto.how === 'manual' ? 'panel-manual' : 'auto';
        }
        const plan = planVoiceParams({ hz: detectedHz, p95: detectedP95, shift: appliedPitch, voice });
        await convertVoice(vocals, converted, appliedPitch, length > 65, plan);
        const mixed = await mixTracks(converted, instrumental, outFile, length, appliedPitch, vocals);
        cacheStore(ckey, {
          file: outFile,
          mode: 'ai',
          pitch: appliedPitch,
          detectedHz,
          voicePlan: plan,
          voice,
          title: picked.title,
          source: picked.source,
          url: picked.url,
          start,
        });

        return json({
          name: path.basename(outFile),
          path: outFile,
          title: picked.title,
          source: picked.source,
          url: picked.url,
          requestedSeconds: length,
          startSeconds: start,
          sourceDurationSeconds: total,
          mode: 'ai',
          pitch: appliedPitch,
          detectedHz,
          detectedP95,
          pitchMode,
          voicePlan: plan,
          separator: separated.separator,
          mastering: mixed.mastering,
          bytes: fs.statSync(outFile).size,
          next: `用 qq_send_voice 传 voice="${path.basename(outFile)}" 发出去`,
        });
      } finally {
        await fsp.rm(base, { recursive: true, force: true }).catch(() => {});
      }
    } catch (error) {
      return err(`唱歌失败：${error?.message ?? error}`);
    }
  },
);

process.on('uncaughtException', (error) => {
  console.error('[mcp-sing] uncaught:', error?.message ?? error);
});
process.on('unhandledRejection', (error) => {
  console.error('[mcp-sing] unhandled:', error?.message ?? error);
});

export { searchSongs };

if (!process.env.MCP_SING_NO_SERVE) {
  await server.connect(new StdioServerTransport());
}
