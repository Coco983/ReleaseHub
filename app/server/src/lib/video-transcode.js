/**
 * 视频编码兼容性与自动转码
 * ---------------------------------------------------------------
 * 背景：上传接口只校验扩展名 `.mp4`，不校验内部编码。曾出现用户上传
 *   mp4v（MPEG-4 Part 2）视频，接口 200、文件合法、流端点正常，
 *   但浏览器报 `DEMUXER_ERROR_NO_SUPPORTED_STREAMS` 黑屏无法播放。
 *
 * 浏览器原生 <video> 支持的编码有限：H.264(avc1) / HEVC / VP9 / AV1。
 * 本模块在上传合并落盘后检测实际编码，不兼容的自动转码为 H.264。
 *
 * 工具：portable ffmpeg（放在项目 tools/ 下，无需系统安装）。
 *   tools/ffmpeg-*-build/bin/{ffmpeg.exe,ffprobe.exe}
 *
 * 安全：命令走 execFile（不经过 shell），输入路径由调用方经
 *   assertInsideRoot 校验过，不接受用户可控参数进入命令行。
 */
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, renameSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
// src/lib/ → src/ → server/ → app/ → 项目根（tools 在项目根下）
const SERVER_ROOT = join(__dirname, '..', '..', '..', '..');
const TOOLS_DIR = join(SERVER_ROOT, 'tools');

/** 浏览器可原生解码的编码（小写 codec_name） */
const PLAYABLE = new Set(['h264', 'hevc', 'vp9', 'av1']);

/** 查找 portable ffmpeg 工具目录（按名称前缀，非递归） */
function findToolBin() {
  if (!existsSync(TOOLS_DIR)) return null;
  const dir = readdirSync(TOOLS_DIR).find((n) => n.startsWith('ffmpeg-') && n.includes('build'));
  if (!dir) return null;
  const binDir = join(TOOLS_DIR, dir, 'bin');
  const exe = process.platform === 'win32' ? '.exe' : '';
  const ffmpeg = join(binDir, `ffmpeg${exe}`);
  const ffprobe = join(binDir, `ffprobe${exe}`);
  return existsSync(ffmpeg) && existsSync(ffprobe) ? { ffmpeg, ffprobe } : null;
}

/** ffmpeg 是否可用（供启动自检与断言使用） */
export function isTranscodeAvailable() {
  return !!findToolBin();
}

function run(bin, args, timeout = 600_000) {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`${bin} 执行失败: ${err.message}\n${String(stderr || '').slice(-400)}`));
      resolve(stdout);
    });
  });
}

/**
 * 探测视频主轨道的实际编码。
 * @returns {Promise<{codec:string, codecTag:string, width:number, height:number}>}
 */
export async function detectVideoCodec(filePath) {
  const tools = findToolBin();
  if (!tools) throw new Error('本机未找到 ffmpeg 工具');
  const out = await run(tools.ffprobe, [
    '-v', 'error',
    '-select_streams', 'v:0',
    '-show_entries', 'stream=codec_name,codec_tag_string,width,height',
    '-of', 'json',
    filePath,
  ]);
  const stream = JSON.parse(out)?.streams?.[0] || {};
  return {
    codec: String(stream.codec_name || ''),
    codecTag: String(stream.codec_tag_string || ''),
    width: Number(stream.width) || 0,
    height: Number(stream.height) || 0,
  };
}

/** 编码是否可被浏览器原生播放 */
export function isBrowserPlayable(codec) {
  return PLAYABLE.has(String(codec || '').toLowerCase());
}

/**
 * 确保视频可被浏览器播放：检测编码，必要时转码为 H.264 并**原地替换**文件。
 *
 * 转码参数要点：
 *   -c:v libx264  浏览器兼容性最好
 *   -pix_fmt yuv420p 保证 Safari/旧设备兼容
 *   -movflags +faststart 把 moov 前置，支持边下边播
 *   -c:a aac      音频也转成浏览器支持的格式
 *
 * @param {string} filePath 已落盘的 mp4 绝对路径（调用方需保证路径安全）
 * @returns {Promise<{codec:string, transcoded:boolean, codecAfter:string, width:number, height:number, warning?:string}>}
 */
export async function ensurePlayable(filePath) {
  const tools = findToolBin();
  if (!tools) {
    const meta = { codec: 'unknown', transcoded: false, codecAfter: 'unknown', width: 0, height: 0 };
    // 没有工具时不阻塞上传，但明确告知风险
    return { ...meta, warning: '未检测到 ffmpeg 工具，无法校验视频编码；若无法播放请重新导出为 H.264' };
  }

  const meta = await detectVideoCodec(filePath);
  if (isBrowserPlayable(meta.codec)) {
    return { ...meta, transcoded: false, codecAfter: meta.codec };
  }

  const tmpOut = `${filePath}.h264.tmp.mp4`;
  try {
    await run(tools.ffmpeg, [
      '-y',
      '-i', filePath,
      '-c:v', 'libx264',
      '-preset', 'medium',
      '-crf', '23',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      '-c:a', 'aac',
      '-b:a', '128k',
      tmpOut,
    ]);
    // 转码成功才替换原文件
    unlinkSync(filePath);
    renameSync(tmpOut, filePath);
    return {
      ...meta,
      transcoded: true,
      codecAfter: 'h264',
      warning: `原编码 ${meta.codecTag || meta.codec} 无法在浏览器播放，已自动转码为 H.264`,
    };
  } catch (e) {
    // 清理临时文件，保留原始文件（上传本身不失败）
    try { if (existsSync(tmpOut)) unlinkSync(tmpOut); } catch { /* ignore */ }
    return {
      ...meta,
      transcoded: false,
      codecAfter: meta.codec,
      warning: `视频编码 ${meta.codecTag || meta.codec} 不兼容且自动转码失败：${String(e.message).slice(0, 160)}`,
    };
  }
}
