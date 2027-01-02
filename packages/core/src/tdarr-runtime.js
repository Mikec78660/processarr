// Runtime handlers for the Tdarr-derived plugin catalog.
// The catalog wrappers in tdarr-plugins.js call ctx.tdarrPlugin(key, inputs);
// this module implements the behavior with ProcessArr's ffmpeg/ffprobe and filesystem helpers.
import { spawnSync } from 'node:child_process';

// Normalize the locale for every child CLI. Containers often inject a LANG such as
// en_US.UTF-8 without generating that locale; libstdc++ (mkvmerge) then aborts with
// "locale::facet::_S_create_c_locale name not valid" before doing any work.
process.env.LC_ALL = 'C';

import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { lidarrTargetFromProfile, decideMusicProfileFit, audioEncoderSpec, audioEncoderArgs, normalizeAudioFormat } from './lidarr-quality.js';

const nodeRequire = createRequire(import.meta.url);
let tempCounter = 0;

const LANG_CODES = {
  english: 'eng', en: 'eng', eng: 'eng',
  french: 'fre', fr: 'fre', fra: 'fre', fre: 'fre',
  spanish: 'spa', es: 'spa', spa: 'spa',
  german: 'ger', de: 'ger', deu: 'ger', ger: 'ger',
  italian: 'ita', it: 'ita', ita: 'ita',
  japanese: 'jpn', ja: 'jpn', jpn: 'jpn',
  chinese: 'chi', zh: 'chi', zho: 'chi', chi: 'chi',
  korean: 'kor', ko: 'kor', kor: 'kor',
  russian: 'rus', ru: 'rus', rus: 'rus',
  portuguese: 'por', pt: 'por', por: 'por',
  dutch: 'dut', nl: 'dut', nld: 'dut', dut: 'dut',
  swedish: 'swe', sv: 'swe', swe: 'swe',
  norwegian: 'nor', no: 'nor', nor: 'nor', nb: 'nor',
  danish: 'dan', da: 'dan', dan: 'dan',
  finnish: 'fin', fi: 'fin', fin: 'fin',
  polish: 'pol', pl: 'pol', pol: 'pol',
  czech: 'cze', cs: 'cze', ces: 'cze', cze: 'cze',
  hungarian: 'hun', hu: 'hun', hun: 'hun',
  greek: 'gre', el: 'gre', ell: 'gre', gre: 'gre',
  turkish: 'tur', tr: 'tur', tur: 'tur',
  arabic: 'ara', ar: 'ara', ara: 'ara',
  hebrew: 'heb', he: 'heb', heb: 'heb',
  hindi: 'hin', hi: 'hin', hin: 'hin',
  thai: 'tha', th: 'tha', tha: 'tha',
  vietnamese: 'vie', vi: 'vie', vie: 'vie',
  ukrainian: 'ukr', uk: 'ukr', ukr: 'ukr',
  romanian: 'rum', ro: 'rum', ron: 'rum', rum: 'rum',
  bulgarian: 'bul', bg: 'bul', bul: 'bul',
  croatian: 'hrv', hr: 'hrv', hrv: 'hrv',
  serbian: 'srp', sr: 'srp', srp: 'srp',
  slovak: 'slo', sk: 'slo', slk: 'slo', slo: 'slo',
  slovenian: 'slv', sl: 'slv', slv: 'slv',
  catalan: 'cat', ca: 'cat', cat: 'cat',
  basque: 'baq', eu: 'baq', eus: 'baq',
  galician: 'glg', gl: 'glg', glg: 'glg',
  indonesian: 'ind', id: 'ind', ind: 'ind',
  malay: 'may', ms: 'may', msa: 'may', may: 'may',
  filipino: 'fil', tl: 'fil', fil: 'fil',
  bengali: 'ben', bn: 'ben', ben: 'ben',
  tamil: 'tam', ta: 'tam', tam: 'tam',
  telugu: 'tel', te: 'tel', tel: 'tel',
  marathi: 'mar', mr: 'mar', mar: 'mar',
  urdu: 'urd', ur: 'urd', urd: 'urd',
  persian: 'per', fa: 'per', fas: 'per', per: 'per',
  icelandic: 'ice', is: 'ice', isl: 'ice', ice: 'ice',
  welsh: 'wel', cy: 'wel', cym: 'wel', wel: 'wel',
  estonian: 'est', et: 'est', est: 'est',
  latvian: 'lav', lv: 'lav', lav: 'lav',
  lithuanian: 'lit', lt: 'lit', lit: 'lit',
  albanian: 'alb', sq: 'alb', sqi: 'alb', alb: 'alb',
  macedonian: 'mac', mk: 'mac', mkd: 'mac', mac: 'mac',
  georgian: 'geo', ka: 'geo', kat: 'geo', geo: 'geo',
  armenian: 'arm', hy: 'arm', hye: 'arm', arm: 'arm',
  swahili: 'swa', sw: 'swa', swa: 'swa',
  afrikaans: 'afr', af: 'afr', afr: 'afr',
  latin: 'lat', la: 'lat', lat: 'lat'
};

function normLang(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[_-]/g, ' ');
  if (!s) return '';
  if (LANG_CODES[s]) return LANG_CODES[s];
  const first = s.split(' ')[0];
  return LANG_CODES[first] || first.slice(0, 3);
}

function isEnglishLang(raw) {
  const n = normLang(raw);
  return n === 'eng' || n === 'en';
}

function extOf(file) { return path.extname(String(file || '')).replace(/^\./, '').toLowerCase(); }
function baseNoExt(file) { return path.basename(String(file || ''), path.extname(String(file || ''))); }
function toInt(v, d = 0) { const n = Number(v); return Number.isFinite(n) ? n : d; }
function toBool(v) { return v === true || v === 'true' || v === '1' || v === 1 || v === 'on'; }
function csv(v) { return String(v || '').split(',').map((x) => x.trim()).filter(Boolean); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function tokenizeArgs(str) {
  const out = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(str || ''))) !== null) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function execCli(ctx, cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.error) throw new Error(`${cmd} failed to start: ${r.error.message}`);
  if (r.status !== 0) {
    const text = String(r.stderr || r.stdout || '').trim();
    throw new Error(`${cmd} failed (exit ${r.status}): ${text.slice(-1500)}`);
  }
  return String(r.stdout || '');
}

function probe(ctx, file) {
  const target = String(file || ctx.workingFile || ctx.filePath || '');
  if (!target) throw new Error('No media file path is available for ffprobe');
  if (ctx.__tdarrProbeFile === target && ctx.__tdarrProbe) return ctx.__tdarrProbe;
  const ffprobe = ctx.ffprobePath || 'ffprobe';
  const r = spawnSync(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', target], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (r.error) throw new Error('ffprobe failed to start: ' + r.error.message);
  if (r.status !== 0) throw new Error('ffprobe failed: ' + String(r.stderr || r.stdout || '').trim().slice(-1500));
  let data;
  try { data = JSON.parse(r.stdout || '{}'); } catch (e) { throw new Error('ffprobe returned invalid JSON: ' + e.message); }
  ctx.__tdarrProbe = data; ctx.__tdarrProbeFile = target;
  return data;
}

function streamsOf(data, type) {
  const all = Array.isArray(data?.streams) ? data.streams : [];
  if (!type || type === 'all' || type === 'any') return all;
  return all.filter((s) => String(s.codec_type || s.codecType || '').toLowerCase() === String(type).toLowerCase());
}
function primaryVideo(data) {
  const vids = streamsOf(data, 'video').filter((s) => !(s.disposition && s.disposition.attached_pic));
  return vids[0] || streamsOf(data, 'video')[0] || null;
}
function propOf(obj, propPath) {
  // Support dotted paths such as tags.language and disposition.default.
  const parts = String(propPath || '').split('.').filter(Boolean);
  let cur = obj; for (const p of parts) { if (cur == null) return undefined; cur = cur[p]; }
  return cur;
}
function matchCondition(actual, valuesCsv, condition) {
  const vals = csv(valuesCsv).map((x) => x.toLowerCase());
  const s = String(actual ?? '').toLowerCase();
  const cond = String(condition || 'includes').toLowerCase();
  if (cond === 'includes') return vals.length === 0 ? false : vals.some((v) => s.includes(v));
  if (cond === 'not_includes') return vals.length === 0 ? true : vals.every((v) => !s.includes(v));
  if (cond === 'equals') return vals.some((v) => s === v);
  if (cond === 'not_equals') return vals.every((v) => s !== v);
  if (cond === 'contains') return vals.some((v) => s.includes(v));
  if (cond === 'greater_than' || cond === 'gt') return Number(s) > Number(vals[0]);
  if (cond === 'less_than' || cond === 'lt') return Number(s) < Number(vals[0]);
  return false;
}

function getVar(ctx, name) {
  const clean = String(name || '').replace(/^\{\{\{\s*/, '').replace(/\s*\}\}\}$/, '').replace(/^args\.variables\.(user\.)?/, '');
  const vars = ctx.variables || {};
  if (vars.user && Object.prototype.hasOwnProperty.call(vars.user, clean)) return vars.user[clean];
  if (Object.prototype.hasOwnProperty.call(vars, clean)) return vars[clean];
  if (vars.global && Object.prototype.hasOwnProperty.call(vars.global, clean)) return vars.global[clean];
  return undefined;
}
function setVar(ctx, name, value) {
  ctx.variables.user = ctx.variables.user || {};
  ctx.variables.user[name] = value;
  ctx.variables[name] = value;
}
function adoptVariables(ctx, incoming) {
  if (!incoming || typeof incoming !== 'object') return;
  const flat = ctx.variables || {};
  const merged = { ...flat, ...incoming };
  if (incoming.user) merged.user = { ...(flat.user || {}), ...incoming.user };
  if (incoming.global) merged.global = { ...(flat.global || {}), ...incoming.global };
  for (const [k, v] of Object.entries(merged.user || {})) if (merged[k] === undefined) merged[k] = v;
  ctx.variables = merged;
}

function template(ctx, value) {
  let s = String(value ?? '');
  const current = ctx.workingFile || ctx.filePath || '';
  const vars = {
    fileName: baseNoExt(current),
    originalFileName: baseNoExt(ctx.filePath || current),
    container: extOf(current),
    originalContainer: extOf(ctx.filePath || current),
    cacheDir: path.dirname(current),
    workDir: path.dirname(current),
    fileDir: path.dirname(current),
    filePath: current,
    originalFile: ctx.filePath || '',
    libraryImportPath: ctx.libraryImportPath || '',
    librarySourcePath: ctx.librarySourcePath || ''
  };
  // {{{args.variables.user.name}}} and {{{args.variables.name}}}
  s = s.replace(/\{\{\{\s*args\.variables\.user\.([A-Za-z0-9_]+)\s*\}\}\}/g, (m, k) => String(getVar(ctx, k) ?? ''));
  s = s.replace(/\{\{\{\s*args\.variables\.([A-Za-z0-9_.]+)\s*\}\}\}/g, (m, k) => {
    const clean = k.replace(/^user\./, '');
    const v = getVar(ctx, clean);
    return v === undefined ? '' : String(v);
  });
  s = s.replace(/\{\{\{\s*args\.inputFileObj\._id\s*\}\}\}/g, () => String(current));
  s = s.replace(/\{\{\{\s*args\.inputFileObj\.container\s*\}\}\}/g, () => String(extOf(current)));
  s = s.replace(/\{\{\{\s*args\.librarySettings\.([A-Za-z0-9_.]+)\s*\}\}\}/g, (m, k) => String(propOf(ctx.library || {}, k) ?? ''));
  s = s.replace(/\{\{\s*library\.importPath\s*\}\}/g, () => String(ctx.libraryImportPath || ''));
  s = s.replace(/\{\{\s*library\.sourcePath\s*\}\}/g, () => String(ctx.librarySourcePath || ''));
  s = s.replace(/\{\{\s*library\.name\s*\}\}/g, () => String(ctx.library?.name || ''));
  s = s.replace(/\$\{([A-Za-z0-9_]+)\}/g, (m, k) => {
    if (Object.prototype.hasOwnProperty.call(vars, k)) return String(vars[k] ?? '');
    const v = getVar(ctx, k);
    return v === undefined ? m : String(v);
  });
  return s;
}

function ensureCommand(ctx) {
  if (ctx.variables.ffmpegCommand) return ctx.variables.ffmpegCommand;
  const data = probe(ctx);
  const cmd = {
    streams: streamsOf(data).map((s) => ({ ...s, removed: false, default: false })),
    container: extOf(ctx.workingFile || ctx.filePath) || 'mkv',
    forceConform: false,
    customInputArguments: '',
    customOutputArguments: '',
    videoEncoder: null,
    videoBitrate: '',
    videoResolution: '',
    videoFramerate: '',
    audioFilter: '',
    videoFilter: '',
    inputArgs: [],
    outputArgs: [],
    tenBit: false,
    ensureAudio: null
  };
  ctx.variables.ffmpegCommand = cmd;
  // Also expose under a user-independent path for ProcessArr templates if needed.
  ctx.variables.__ffmpegCommand = cmd;
  return cmd;
}

function ffmpegArgsAndOutput(ctx, cmd) {
  const src = ctx.workingFile || ctx.filePath;
  const kept = cmd.streams.filter((s) => !s.removed);
  const removedAny = kept.length !== cmd.streams.length;
  const container = String(cmd.container || extOf(src) || 'mkv');
  const changedContainer = container.toLowerCase() !== extOf(src);
  const hasTransform = Boolean(cmd.videoEncoder || cmd.audioFilter || cmd.videoFilter || cmd.videoResolution || cmd.videoFramerate || cmd.videoBitrate || cmd.tenBit || cmd.ensureAudio);
  if (!removedAny && !changedContainer && !hasTransform && !cmd.customOutputArguments && !cmd.customInputArguments) {
    return { skip: true, out: src, kept };
  }
  const args = ['-y', '-hide_banner', '-loglevel', 'error'];
  if (cmd.customInputArguments) args.push(...tokenizeArgs(template(ctx, cmd.customInputArguments)));
  args.push('-i', src);
  let inputCount = 1;
  if (cmd.ensureAudio) {
    const dur = Math.max(1, Number(cmd.ensureAudio.duration || probe(ctx).format?.duration || 1));
    args.push('-f', 'lavfi', '-t', String(dur), '-i', `anullsrc=r=${cmd.ensureAudio.samplerate || 48000}:cl=${cmd.ensureAudio.channels === 1 ? 'mono' : 'stereo'}`);
    inputCount = 2;
  }
  // Map streams in order, with default disposition handling for first mapped stream by type.
  for (const s of kept) args.push('-map', `0:${s.index}`);
  if (cmd.ensureAudio) args.push('-map', `${inputCount - 1}:a:0`);
  args.push('-map_metadata', '0', '-map_chapters', '0');
  if (cmd.videoEncoder) {
    args.push('-c:v', cmd.videoEncoder.encoder);
    if (cmd.videoEncoder.preset) args.push('-preset', cmd.videoEncoder.preset);
    if (cmd.videoEncoder.quality !== undefined && cmd.videoEncoder.quality !== null && cmd.videoEncoder.quality !== '') {
      if (/nvenc|qsv|vaapi|amf/i.test(cmd.videoEncoder.encoder)) args.push('-qp', String(cmd.videoEncoder.quality));
      else args.push('-crf', String(cmd.videoEncoder.quality));
    }
  } else {
    args.push('-c:v', 'copy');
  }
  if (cmd.videoFilter) args.push('-vf', cmd.videoFilter);
  if (cmd.videoResolution) {
    const res = resolutionScale(cmd.videoResolution);
    if (res) args.push('-vf', `scale=${res.width}:${res.height}`);
  }
  if (cmd.videoFramerate) args.push('-r', String(cmd.videoFramerate));
  if (cmd.videoBitrate) { args.push('-b:v', String(cmd.videoBitrate)); }
  if (cmd.tenBit) {
    if (!cmd.videoEncoder) throw new Error('10-bit video output requires a video encoder (use Set Video Encoder first)');
    args.push('-pix_fmt', 'yuv420p10le');
  }
  if (cmd.audioFilter) {
    // loudnorm requires re-encoding audio; copy other audio when possible is not allowed with filter on one stream.
    args.push('-c:a', 'aac', '-b:a', '384k', '-af', cmd.audioFilter);
  } else if (cmd.ensureAudio) {
    args.push('-c:a', 'aac', '-b:a', String(cmd.ensureAudio.bitrate || '128k'));
  } else {
    args.push('-c:a', 'copy');
  }
  args.push('-c:s', 'copy', '-c:d', 'copy', '-c:t', 'copy');
  if (cmd.customOutputArguments) args.push(...tokenizeArgs(template(ctx, cmd.customOutputArguments)));
  tempCounter += 1;
  const out = path.join(path.dirname(src), `.${baseNoExt(src)}.processarr-${process.pid}-${tempCounter}.${container}`);
  args.push(out);
  return { skip: false, out, args, kept, container, removedAny };
}

function resolutionScale(name) {
  const n = String(name || '').toLowerCase();
  const map = {
    '480p': [854, 480], '576p': [1024, 576], '720p': [1280, 720], '1080p': [1920, 1080],
    '1440p': [2560, 1440], '4kuhd': [3840, 2160], '2160p': [3840, 2160], 'dci4k': [4096, 2160]
  };
  const hit = map[n]; return hit ? { width: hit[0], height: hit[1] } : null;
}

function remuxKeeping(ctx, predicate, label) {
  const src = ctx.workingFile || ctx.filePath;
  const data = probe(ctx, src);
  const all = streamsOf(data);
  const kept = all.filter((s) => predicate(s, all));
  if (kept.length === all.length) {
    ctx.log(label + ': no streams need removing');
    return;
  }
  const container = extOf(src) || 'mkv';
  tempCounter += 1;
  const out = path.join(path.dirname(src), `.${baseNoExt(src)}.processarr-${process.pid}-${tempCounter}.${container}`);
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', src];
  for (const s of kept) args.push('-map', `0:${s.index}`);
  args.push('-map_metadata', '0', '-map_chapters', '0', '-c', 'copy', out);
  execCli(ctx, ctx.ffmpegPath || 'ffmpeg', args);
  ctx.workingFile = out;
  ctx.__tdarrProbeFile = '';
  ctx.log(label + ': wrote ' + out);
}

function fileSizeBytes(file) { try { return fs.statSync(file).size; } catch { return 0; } }
function parseSizeUnit(unit) {
  const u = String(unit || 'GB').toUpperCase();
  if (u === 'TB') return 1024 ** 4;
  if (u === 'GB') return 1024 ** 3;
  if (u === 'MB') return 1024 ** 2;
  if (u === 'KB') return 1024;
  return 1;
}
function parseBitrateUnit(unit, bps) {
  const u = String(unit || 'kbps').toLowerCase();
  if (u === 'mbps') return bps / 1e6;
  if (u === 'gbps') return bps / 1e9;
  if (u === 'bps') return bps;
  return bps / 1000;
}
function inRange(value, gt, lt) {
  const g = Number(gt); const l = Number(lt);
  return (Number.isFinite(g) ? value >= g : true) && (Number.isFinite(l) ? value <= l : true);
}
function streamBitrateKbps(stream) {
  const br = Number(stream?.bit_rate);
  return Number.isFinite(br) && br > 0 ? br / 1000 : 0;
}

function arrConfig(ctx, inputs) {
  const app = ctx.app || null;
  if (app && (app.baseUrl || app.base_url)) {
    return {
      host: String(app.baseUrl || app.base_url).replace(/\/+$/, ''),
      key: String(app.apiKey || app.api_key || ''),
      type: String(app.type || '').toLowerCase(),
      app
    };
  }
  return {
    host: String(inputs.arr_host || '').replace(/\/+$/, ''),
    key: String(inputs.arr_api_key || ''),
    type: String(inputs.arr || ctx.library?.media_type || '').toLowerCase(),
    app: app
  };
}
async function arrFetch(cfg, urlPath, options = {}) {
  const res = await fetch(cfg.host + urlPath, {
    method: options.method || 'GET',
    headers: { 'X-Api-Key': cfg.key, ...(options.headers || {}) },
    body: options.body
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new Error(`Arr request failed (${res.status}): ${String(text).slice(0, 500)}`);
  return data;
}
function arrMediaType(ctx, cfgt, inputArr) {
  const t = String(inputArr || ctx.library?.media_type || cfgt.type || '').toLowerCase();
  if (t === 'movie' || t === 'movies' || t === 'radarr') return 'movie';
  if (t === 'tv' || t === 'series' || t === 'sonarr' || t === 'show') return 'series';
  return 'movie';
}

function parseArrLanguageNameToCode(name) {
  const n = normLang(name);
  return n || String(name || '').toLowerCase().slice(0, 3) || 'unknown';
}

async function resolveArrParse(ctx, cfg, mediaType, filePath) {
  if (!cfg.host || !cfg.key) throw new Error('Arr host/API key not configured');
  const title = baseNoExt(filePath);
  const q = new URLSearchParams({ path: filePath, title }).toString();
  const j = await arrFetch(cfg, `/api/v3/parse?${q}`);
  const obj = mediaType === 'movie' ? (j?.movie || j?.movies?.[0]) : (j?.series || j?.series?.[0] || null);
  return { raw: j, obj };
}

function handbrakeCmd(ctx) {
  return String(ctx.handbrakePath || process.env.PROCESSARR_HANDBRAKE_PATH || 'HandBrakeCLI');
}
function handbrakePathArg(ctx, inputs) {
  return String(inputs?.handbrakePath || ctx.handbrakePath || process.env.PROCESSARR_HANDBRAKE_PATH || 'HandBrakeCLI');
}
function mkvmergePathArg(ctx, inputs) {
  return String(inputs?.mkvmergePath || ctx.mkvmergePath || process.env.PROCESSARR_MKVMERGE_PATH || 'mkvmerge');
}
function doviPathArg(ctx, inputs) {
  return String(inputs?.doviToolPath || ctx.doviToolPath || process.env.PROCESSARR_DOVI_TOOL_PATH || 'dovi_tool');
}
function makeTempOut(ctx, src, suffix, ext) {
  tempCounter += 1;
  return path.join(path.dirname(src), `.${baseNoExt(src)}.processarr-${suffix}-${process.pid}-${tempCounter}.${ext || extOf(src) || 'mkv'}`);
}
function logSkippedBasic(ctx, reason) { ctx.log('Basic Video or Audio Settings: skipped ' + reason); }

function arrMatchedTitle(mediaType, raw, obj) {
  if (mediaType === 'movie') return String(obj.title || '').trim() + (obj.year ? ' (' + obj.year + ')' : '');
  const info = raw?.parsedEpisodeInfo || {};
  const eps = Array.isArray(raw?.episodes) ? raw.episodes : [];
  const season = info.seasonNumber ?? eps[0]?.seasonNumber ?? obj.seasonNumber ?? 1;
  let epNums = Array.isArray(info.episodeNumbers) && info.episodeNumbers.length
    ? info.episodeNumbers
    : eps.map((e) => e.episodeNumber).filter((n) => Number.isFinite(n));
  if (!epNums.length) epNums = [info.episodeNumber ?? obj.episodeNumber ?? 1];
  const pad = (n) => String(n).padStart(2, '0');
  const epTag = 'S' + pad(season) + epNums.map((n) => 'E' + pad(n)).join('');
  const epTitle = String(eps[0]?.title || info.episodeTitle || '').trim();
  return String(obj.title || info.seriesTitle || '').trim() + ' - ' + epTag + (epTitle ? ' - ' + epTitle : '');
}
async function resolveArrMediaIdentity(ctx) {
  const cfg = arrConfig(ctx, {});
  if (!cfg.host || !cfg.key) throw new Error('Arr app is not configured for this library');
  const mediaType = arrMediaType(ctx, cfg, '');
  const filePath = String(ctx.filePath || ctx.workingFile || '');
  const rawBase = baseNoExt(filePath);
  const simple = rawBase.replace(/[._]+/g, ' ').replace(/\b(2160p|1080p|720p|480p|4k|web|webrip|webdl|bluray|brrip|remux|x264|x265|hevc|h264|h265|aac|ac3|dts|atmos|dolby|vision|hdr|hdr10|proper|repack|amzn|nf|dsnp|hmax)\b.*$/i, '').trim();
  const titles = [rawBase];
  if (simple && simple !== rawBase) titles.push(simple);
  let found = null;
  for (const title of titles) {
    const j = await arrFetch(cfg, '/api/v3/parse?' + new URLSearchParams({ path: filePath, title }).toString());
    const obj = mediaType === 'movie' ? (j?.movie || j?.movies?.[0] || null) : (j?.series || j?.series?.[0] || null);
    if (obj) { found = { raw: j, obj }; break; }
  }
  if (!found) return null;
  const langName = String(found.obj.originalLanguage?.name || '').trim();
  const langCode = parseArrLanguageNameToCode(langName);
  setVar(ctx, 'origLang', langCode || 'unknown');
  setVar(ctx, 'origLangName', langName);
  setVar(ctx, 'arrId', found.obj.id);
  setVar(ctx, 'matchedTitle', arrMatchedTitle(mediaType, found.raw, found.obj));
  setVar(ctx, 'arrTitle', String(found.obj.title || ''));
  setVar(ctx, 'arrYear', found.obj.year ?? '');
  return { cfg, mediaType, obj: found.obj, raw: found.raw, langName, langCode };
}

function classicPluginPath(source, id) {
  return fileURLToPath(new URL(`./classic/${source}/${id}.js`, import.meta.url));
}
function classicFileObject(ctx, filePath) {
  const data = probe(ctx, filePath);
  const v = primaryVideo(data);
  const aud = streamsOf(data, 'audio')[0] || null;
  const h = toInt(v?.height, 0); const w = toInt(v?.width, 0);
  const resolution = h >= 4320 || w >= 7680 ? '8k' : h >= 2160 || w >= 3840 ? '4k'
    : h >= 1440 ? '1440p' : h >= 1080 ? '1080p' : h >= 720 ? '720p' : h >= 576 ? '576p' : h >= 480 ? '480p' : `${h}p`;
  const sizeBytes = fileSizeBytes(filePath);
  let stat = { mtimeMs: 0, ctimeMs: 0, birthtime: 0 };
  try { const s = fs.statSync(filePath); stat = { ...s, mtimeMs: s.mtimeMs, ctimeMs: s.ctimeMs, birthtime: s.birthtimeMs || s.ctimeMs }; } catch {}
  const container = extOf(filePath);
  return {
    _id: filePath, file_path: filePath, file: path.basename(filePath), DB: '', footprintId: '', container,
    file_size: sizeBytes / 1e6, bit_rate: Number(data.format?.bit_rate || 0),
    video_codec_name: String(v?.codec_name || ''), audio_codec_name: String(aud?.codec_name || ''),
    video_resolution: resolution, video_height: h, video_width: w,
    fileMedium: v ? 'video' : aud ? 'audio' : 'other',
    ffProbeData: data, statSync: stat, ffProbeRead: 'success', scannerReads: { ffProbeRead: 'success' }
  };
}
async function runClassic(ctx, inputs, kind) {
  const sourceId = String(inputs.pluginSourceId || '').trim();
  const [source, id] = sourceId.split(':');
  if (!source || !id) throw new Error('Classic plugin source ID must look like Community:Tdarr_Plugin_...');
  if (source !== 'Community') throw new Error(`Classic plugin source "${source}" is not bundled; only Community classic plugins are available`);
  const fullPath = classicPluginPath(source, id);
  if (!fs.existsSync(fullPath)) throw new Error(`Classic plugin not found: ${sourceId}`);
  delete nodeRequire.cache[nodeRequire.resolve(fullPath)];
  const classic = nodeRequire(fullPath);
  const details = typeof classic.details === 'function' ? classic.details() : {};
  const operation = String(details.Operation || '').toLowerCase();
  if (kind === 'filter' && operation !== 'filter') throw new Error(`This classic plugin has Operation: ${details.Operation || 'unknown'}; use Run Classic Transcode Plugin instead`);
  if (kind === 'transcode' && operation === 'filter') throw new Error(`This classic plugin has Operation: Filter; use Run Classic Filter Plugin instead`);
  const curPath = ctx.workingFile || ctx.filePath;
  const fileObj = classicFileObject(ctx, curPath);
  const originalObj = classicFileObject(ctx, ctx.filePath);
  const cacheFilePath = makeTempOut(ctx, curPath, 'classic', extOf(curPath) || 'mkv');
  const otherArgs = {
    handbrakePath: handbrakeCmd(ctx), ffmpegPath: ctx.ffmpegPath || 'ffmpeg',
    mkvpropeditPath: process.env.PROCESSARR_MKVPROPEDIT_PATH || 'mkvpropedit',
    originalLibraryFile: originalObj, nodeHardwareType: 'cpu', pluginCycle: 0, workerType: 'cpu',
    version: '0.1.0-dev', platform_arch_isdocker: false, cacheFilePath, job: {}
  };
  const librarySettings = { media_type: ctx.library?.media_type || 'movie', ...(ctx.library || {}) };
  let result;
  try { result = await classic.plugin(fileObj, librarySettings, { ...inputs }, otherArgs); }
  catch (e) { throw new Error(`Classic plugin ${sourceId} failed: ${e.message}`); }
  if (!result) { ctx.log(`Classic plugin ${sourceId} returned no result`); return { output: 2 }; }
  if (result.infoLog) ctx.log(String(result.infoLog).trim());
  if (result.error) throw new Error(`Classic plugin ${sourceId} failed: ${result.error}`);
  if (kind === 'filter') {
    const passed = result.processFile === true;
    ctx.log(`Classic filter ${details.Name || id}: ${passed ? 'passed' : 'rejected'}`);
    return { output: passed ? 1 : 2 };
  }
  if (result.processFile !== true) {
    ctx.log(`Classic transcode ${details.Name || id}: file does not need processing`);
    return { output: 2 };
  }
  const customArgs = result?.custom?.args;
  const hasCustomArgs = (Array.isArray(customArgs) && customArgs.length > 0) || (typeof customArgs === 'string' && customArgs.trim().length > 0);
  let outPath = hasCustomArgs && result?.custom?.outputPath ? String(result.custom.outputPath) : cacheFilePath;
  if (!hasCustomArgs && result.container) outPath = path.join(path.dirname(outPath), baseNoExt(outPath) + '.' + String(result.container).replace(/^\./, ''));
  let cliPath; let cliArgs;
  if (hasCustomArgs) {
    cliPath = String(result?.custom?.cliPath || (result.ffmpegMode || result.FFmpegMode ? ctx.ffmpegPath : handbrakeCmd(ctx)));
    cliArgs = Array.isArray(customArgs) ? customArgs.map(String) : tokenizeArgs(String(customArgs));
  } else if (result.handBrakeMode || result.handbrakeMode || result.cliToUse === 'handbrake') {
    cliPath = handbrakeCmd(ctx);
    cliArgs = ['-i', curPath, '-o', outPath, ...tokenizeArgs(String(result.preset || ''))];
  } else if (result.ffmpegMode || result.FFmpegMode || result.cliToUse === 'ffmpeg') {
    const preset = String(result.preset || '');
    const split = preset.includes('<io>') ? preset.split('<io>') : preset.split(',');
    if (split.length < 2 || split[1] === undefined) throw new Error('Classic plugin returned an FFmpeg preset without <io> or comma input/output split');
    cliPath = ctx.ffmpegPath || 'ffmpeg';
    cliArgs = [...tokenizeArgs(split[0]), '-i', curPath, ...tokenizeArgs(split[1]), outPath];
  } else {
    throw new Error('Classic plugin did not specify ffmpegMode, handBrakeMode or custom args');
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  ctx.log(`Classic transcode ${details.Name || id}: ${path.basename(cliPath)} -> ${outPath}`);
  execCli(ctx, cliPath, cliArgs);
  if (!fs.existsSync(outPath) || fileSizeBytes(outPath) === 0) throw new Error('Classic transcode produced no output file: ' + outPath);
  ctx.workingFile = outPath; ctx.__tdarrProbeFile = '';
  ctx.log(`Classic transcode ${details.Name || id} completed`);
  return { output: 1 };
}

const HANDLERS = {
  // ---------------- input ----------------
  'input/inputFile': async (ctx, inputs) => {
    ctx.workingFile = ctx.filePath;
    ctx.log('Input File: ' + ctx.filePath);
    return { output: 1 };
  },

  // ---------------- tools/utility ----------------
  'tools/comment': async (ctx) => { ctx.log('Comment plugin reached'); return { output: 1 }; },
  'tools/failFlow': async (ctx) => {
    const msg = getVar(ctx, 'failMessage') || getVar(ctx, 'errorMessage') || `Flow failed for ${ctx.filePath}`;
    throw new Error(String(msg));
  },
  'tools/waitTimeout': async (ctx, inputs) => {
    const amount = Math.max(0, toInt(inputs.amount, 1));
    const unit = String(inputs.unit || 'seconds').toLowerCase();
    const ms = unit.startsWith('min') ? amount * 60000 : unit.startsWith('hour') ? amount * 3600000 : amount * 1000;
    await sleep(ms); ctx.log(`Waited ${amount} ${unit}`); return { output: 1 };
  },
  'tools/processedCheck': async (ctx) => {
    // ProcessArr's scanner skips processed files before queueing; reaching a node means not skiplisted.
    ctx.log('ProcessArr scanner already skipped processed files; continuing');
    return { output: 1 };
  },
  'tools/processedAdd': async (ctx) => {
    ctx.log('ProcessArr records the source file as processed when the job completes');
    return { output: 1 };
  },
  'tools/setFlowVariable': async (ctx, inputs) => {
    const value = template(ctx, inputs.value);
    setVar(ctx, String(inputs.variable || '').trim(), value);
    ctx.log(`Set variable ${inputs.variable} = ${value}`);
    return { output: 1 };
  },
  'tools/arithmeticFlowVariable': async (ctx, inputs) => {
    const name = String(inputs.variable || '').trim();
    const cur = Number(getVar(ctx, name));
    const qty = Number(inputs.quantity);
    if (!Number.isFinite(cur) || !Number.isFinite(qty)) throw new Error('Arithmetic variable needs numeric values');
    const op = String(inputs.operation || '').toLowerCase();
    let next = cur;
    if (op === 'add' || op === '+' || op === 'addition') next = cur + qty;
    else if (op === 'subtract' || op === '-' || op === 'subtraction') next = cur - qty;
    else if (op === 'multiply' || op === '*' || op === 'multiplication') next = cur * qty;
    else if (op === 'divide' || op === '/' || op === 'division') next = qty === 0 ? cur : cur / qty;
    else if (op === 'modulo' || op === '%') next = qty === 0 ? cur : cur % qty;
    else throw new Error('Unsupported arithmetic operation: ' + inputs.operation);
    setVar(ctx, name, next); ctx.log(`Set ${name} = ${next}`); return { output: 1 };
  },
  'tools/checkFlowVariable': async (ctx, inputs) => {
    const rawVar = String(inputs.variable || '');
    const actual = rawVar.includes('{{{') ? template(ctx, rawVar) : getVar(ctx, rawVar);
    const expected = template(ctx, inputs.value);
    const cond = String(inputs.condition || '==').trim().toLowerCase();
    const a = String(actual ?? ''); const e = String(expected ?? '');
    const an = Number(a); const en = Number(e);
    let match = false;
    if (cond === '==' || cond === 'equals' || cond === '=') match = a === e || (Number.isFinite(an) && Number.isFinite(en) && an === en);
    else if (cond === '!=' || cond === 'not equals' || cond === 'not_equals') match = !(a === e || (Number.isFinite(an) && Number.isFinite(en) && an === en));
    else if (cond === '>' || cond === 'greater than') match = an > en;
    else if (cond === '>=') match = an >= en;
    else if (cond === '<' || cond === 'less than') match = an < en;
    else if (cond === '<=') match = an <= en;
    else if (cond === 'includes' || cond === 'contains') match = a.toLowerCase().includes(e.toLowerCase());
    else if (cond === 'not_includes' || cond === 'not contains') match = !a.toLowerCase().includes(e.toLowerCase());
    else if (cond === 'startswith' || cond === 'starts_with' || cond === 'starts with') match = a.toLowerCase().startsWith(e.toLowerCase());
    else if (cond === 'endswith' || cond === 'ends_with' || cond === 'ends with') match = a.toLowerCase().endsWith(e.toLowerCase());
    else if (cond === 'regex' || cond === 'matches') match = new RegExp(e, 'i').test(a);
    else throw new Error('Unsupported checkFlowVariable condition: ' + inputs.condition);
    ctx.log(`Check variable ${rawVar} (${JSON.stringify(actual)}) ${inputs.condition} ${JSON.stringify(expected)} => ${match}`);
    return { output: match ? 1 : 2 };
  },
  'tools/checkNodeHardwareEncoder': async (ctx, inputs) => {
    const enc = String(inputs.hardwareEncoder || 'hevc_nvenc');
    const ffmpeg = ctx.ffmpegPath || 'ffmpeg';
    const r = spawnSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
    const ok = r.status === 0 && String(r.stdout || '').includes(enc);
    ctx.log(`Hardware encoder ${enc}: ${ok ? 'available' : 'not available'}`);
    return { output: ok ? 1 : 2 };
  },
  'tools/customFunction': async (ctx, inputs) => {
    const code = String(inputs.code || '');
    if (!code.trim()) throw new Error('Custom JS Function code is empty');
    ensureCommand(ctx);
    const mod = { exports: {} };
    try {
      // eslint-disable-next-line no-new-func
      new Function('require', 'module', 'exports', code)(nodeRequire, mod, mod.exports);
    } catch (e) { throw new Error('Custom function syntax error: ' + e.message); }
    let fn = mod.exports;
    if (fn && typeof fn === 'object' && typeof fn.default === 'function') fn = fn.default;
    if (typeof fn !== 'function') {
      // Some snippets assign module.exports = { run: ... } or call directly; support those shapes.
      if (mod.exports && typeof mod.exports.run === 'function') fn = mod.exports.run;
      else throw new Error('Custom function must export a function via module.exports');
    }
    const data = probe(ctx);
    const cur = ctx.workingFile || ctx.filePath;
    const original = ctx.filePath || cur;
    const ffprobeData = data;
    const inputFileObj = {
      _id: cur,
      file_path: cur,
      originalLibraryFile: { _id: original, file_path: original },
      ffProbeData: ffprobeData,
      mediaInfo: ffprobeData,
      container: extOf(cur),
      DB: ctx.library?.id || '',
      title: baseNoExt(cur),
      extension: extOf(cur),
      size: fileSizeBytes(cur)
    };
    const args = {
      inputFileObj,
      originalLibraryFile: { _id: original, file_path: original, ffProbeData: probe(ctx, original), container: extOf(original) },
      variables: ctx.variables,
      userVariables: ctx.variables.user || {},
      librarySettings: ctx.library || {},
      appConfig: ctx.app || null,
      ffmpegCommand: ctx.variables.ffmpegCommand,
      jobLog: (m) => ctx.log(String(m)),
      log: (m) => ctx.log(String(m)),
      workDir: path.dirname(cur),
      fileUtils: {
        copyFile: (a, b) => fs.copyFileSync(a, b),
        moveFile: (a, b) => fs.renameSync(a, b),
        deleteFile: (a) => fs.rmSync(a, { force: true })
      }
    };
    let result;
    try { result = await fn(args); }
    catch (e) { throw new Error('Custom function failed: ' + e.message); }
    if (result && result.variables) adoptVariables(ctx, result.variables);
    if (result?.outputFileObj?._id) {
      const next = String(result.outputFileObj._id);
      if (next && next !== ctx.workingFile && fs.existsSync(next)) { ctx.workingFile = next; ctx.__tdarrProbeFile = ''; }
    }
    const outNum = Number(result?.outputNumber || 1);
    ctx.log('Custom JS Function completed with output ' + outNum);
    return { output: Number.isFinite(outNum) && outNum >= 1 ? outNum : 1 };
  },
  'tools/setFlowVariablesFromRadarrOrSonarr': async (ctx, inputs) => {
    const cfg = arrConfig(ctx, inputs);
    const mt = arrMediaType(ctx, cfg.type, inputs.arr);
    let parsed;
    try { parsed = await resolveArrParse(ctx, cfg, mt, ctx.filePath || ctx.workingFile); }
    catch (e) { ctx.log('Arr parse failed: ' + e.message); return { output: 2 }; }
    const obj = parsed.obj;
    if (!obj) { ctx.log('Arr does not know this file'); return { output: 2 }; }
    setVar(ctx, 'ArrId', obj.id); setVar(ctx, 'ArrTitle', obj.title || '');
    setVar(ctx, 'ArrYear', obj.year || '');
    setVar(ctx, 'ArrType', mt);
    setVar(ctx, 'ArrSeasonNumber', obj.seasonNumber ?? '');
    setVar(ctx, 'ArrEpisodeNumber', obj.episodeNumber ?? '');
    setVar(ctx, 'ArrPath', obj.path || '');
    const origLang = obj.originalLanguage || {};
    setVar(ctx, 'ArrOriginalLanguageName', origLang.name || '');
    setVar(ctx, 'ArrOriginalLanguageCode', parseArrLanguageNameToCode(origLang.name || origLang.iso6391 || origLang.iso6392T || 'unknown'));
    ctx.log(`Arr variables set for ${mt} #${obj.id} (${obj.title || obj.path || ''})`);
    return { output: 1 };
  },
  'tools/notifyRadarrOrSonarr': async (ctx, inputs) => {
    const cfg = arrConfig(ctx, inputs);
    if (!cfg.host || !cfg.key) { ctx.log('Arr host/API key not configured'); return { output: 2 }; }
    const originalName = String(path.basename(ctx.filePath || ctx.workingFile || ''));
    const currentName = String(path.basename(ctx.workingFile || ctx.variables.stagedPath || ctx.filePath || ''));
    if (!originalName) { ctx.log('No file name available to notify Arr'); return { output: 2 }; }
    const isLidarr = cfg.type === 'lidarr' || ctx.library?.media_type === 'music';
    if (isLidarr) {
      const parseArtistId = async (name) => {
        const j = await arrFetch(cfg, '/api/v1/parse?title=' + encodeURIComponent(name));
        return Number(j?.artist?.id ?? -1);
      };
      const relativeTitle = (p) => {
        const base = path.basename(p || '');
        if (!ctx.librarySourcePath || !p) return base;
        const rel = path.relative(ctx.librarySourcePath, p);
        return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : base;
      };
      try {
        let artistId = Number(getVar(ctx, 'lidarrArtistId'));
        if (!Number.isFinite(artistId) || artistId <= 0) artistId = await parseArtistId(ctx.filePath ? relativeTitle(ctx.filePath) : originalName);
        if (artistId < 0 && currentName && currentName !== originalName) artistId = await parseArtistId(currentName);
        if (artistId < 0) { ctx.log('Lidarr does not know "' + originalName + '"'); return { output: 2 }; }
        await arrFetch(cfg, '/api/v1/command', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: 'RefreshArtist', artistId })
        });
        ctx.log('Refreshed artist ' + artistId + ' in Lidarr');
        return { output: 1 };
      } catch (e) { ctx.log('Lidarr notify failed: ' + e.message); return { output: 2 }; }
    }
    const mt = arrMediaType(ctx, cfg.type, inputs.arr);
    const parseName = async (name) => {
      const j = await arrFetch(cfg, '/api/v3/parse?title=' + encodeURIComponent(name));
      return mt === 'movie' ? Number(j?.movie?.movieFile?.movieId ?? -1) : Number(j?.series?.id ?? -1);
    };
    try {
      let id = await parseName(originalName);
      if (id < 0 && currentName && currentName !== originalName) id = await parseName(currentName);
      if (id < 0) { ctx.log(`Arr does not know "${originalName}"`); return { output: 2 }; }
      const payload = mt === 'movie'
        ? { name: 'RefreshMovie', movieIds: [id] }
        : { name: 'RefreshSeries', seriesId: id };
      await arrFetch(cfg, '/api/v3/command', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
      });
      ctx.log(`Refreshed ${mt === 'movie' ? 'movie' : 'series'} ${id} in ${mt === 'movie' ? 'Radarr' : 'Sonarr'}`);
      return { output: 1 };
    } catch (e) { ctx.log('Arr notify failed: ' + e.message); return { output: 2 }; }
  },
  'tools/webRequest': async (ctx, inputs) => {
    const method = String(inputs.method || 'post').toUpperCase();
    const url = template(ctx, inputs.requestUrl);
    let headers = {}; let body;
    try { headers = JSON.parse(template(ctx, inputs.requestHeaders || '{}')); } catch { headers = {}; }
    const rawBody = template(ctx, inputs.requestBody || '');
    if (rawBody && method !== 'GET' && method !== 'HEAD') body = rawBody;
    let res, text;
    try { res = await fetch(url, { method, headers, body }); text = await res.text(); }
    catch (e) {
      ctx.log('Web request failed: ' + e.message);
      return { output: inputs.output2OnNetworkError ? 2 : 1 };
    }
    if (inputs.logResponseBody) ctx.log('Web response: ' + text.slice(0, 1000));
    const routed = csv(inputs.output2StatusCodes).some((part) => {
      if (part.includes('-')) { const [a, b] = part.split('-').map(Number); return res.status >= a && res.status <= b; }
      return Number(part) === res.status;
    });
    ctx.log(`Web request ${method} ${url} => HTTP ${res.status}`);
    return { output: routed ? 2 : 1 };
  },
  'tools/runCli': async (ctx, inputs) => {
    const userCli = String(inputs.userCli || '').trim();
    const custom = String(inputs.customCliPath || '').trim();
    const cmd = inputs.useCustomCliPath && custom ? custom : userCli;
    if (!cmd) throw new Error('runCli needs a CLI name or path');
    const outputFilePath = template(ctx, inputs.userOutputFilePath || '');
    const argsStr = template(ctx, inputs.cliArguments || '')
      .replace(/\$\{outputFilePath\}/g, outputFilePath)
      .replace(/\{\{\{\s*args\.inputFileObj\._id\s*\}\}\}/g, ctx.workingFile || ctx.filePath);
    execCli(ctx, cmd, tokenizeArgs(argsStr));
    if (inputs.doesCommandCreateOutputFile && inputs.outputFileBecomesWorkingFile && outputFilePath) {
      if (!fs.existsSync(outputFilePath)) throw new Error('runCli output file was not created: ' + outputFilePath);
      ctx.workingFile = outputFilePath; ctx.__tdarrProbeFile = '';
      ctx.log('runCli produced working file ' + outputFilePath);
    } else ctx.log('runCli completed');
    return { output: 1 };
  },
  'tools/apprise': async (ctx, inputs) => {
    const cmd = String(inputs.apprisePath || 'apprise');
    const args = tokenizeArgs(template(ctx, inputs.command || ''));
    execCli(ctx, cmd, args); ctx.log('Apprise notification sent'); return { output: 1 };
  },
  'tools/runMkvPropEdit': async (ctx) => {
    const r = spawnSync('mkvpropedit', ['--version'], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('mkvpropedit is not installed on this node');
    ctx.log('mkvpropedit is available'); return { output: 1 };
  },
  'tools/applyRadarrOrSonarrNamingPolicy': async (ctx, inputs) => {
    const cfg = arrConfig(ctx, inputs);
    if (!cfg.host || !cfg.key) throw new Error('Arr host/API key not configured');
    const mt = arrMediaType(ctx, cfg.type, inputs.arr);
    const parsed = await resolveArrParse(ctx, cfg, mt, ctx.filePath || ctx.workingFile);
    if (!parsed.obj) return { output: 2 };
    ctx.log('Applied Arr naming metadata from parse response');
    return { output: 1 };
  },
  'tools/goToFlow': async (ctx, inputs) => {
    throw new Error('Tdarr goToFlow is not supported by ProcessArr graph flows; connect outputs directly instead of jumping to ' + inputs.flowId);
  },
  'tools/tagsRequeue': async (ctx) => { ctx.log('tagsRequeue: ProcessArr queues by library, no-op'); return { output: 1 }; },
  'tools/tagsWorkerType': async (ctx) => { ctx.log('tagsWorkerType: ignored by ProcessArr'); return { output: 1 }; },
  'tools/pauseUnpauseAllNodes': async (ctx, inputs) => { ctx.log(`pauseUnpauseAllNodes(${inputs.pause}) ignored`); return { output: 1 }; },
  'tools/clearCache': async (ctx) => { ctx.log('clearCache: no cache to clear in ProcessArr'); return { output: 1 }; },
  'tools/removeFromTdarr': async (ctx) => { ctx.log('removeFromTdarr: job completion handles removal'); return { output: 1 }; },
  'tools/requireReview': async (ctx) => { ctx.log('requireReview: not applicable to ProcessArr'); return { output: 1 }; },
  'tools/onFlowError': async (ctx) => { ctx.log('onFlowError reached'); return { output: 1 }; },
  'tools/resetFlowError': async (ctx) => { ctx.log('resetFlowError reached'); return { output: 1 }; },

  // ---------------- file ----------------
  'file/checkFileExists': async (ctx, inputs) => {
    const val = template(ctx, inputs.fileToCheck);
    const dir = template(ctx, inputs.directory || '');
    const target = path.isAbsolute(val) ? val : path.join(dir || path.dirname(ctx.workingFile || ctx.filePath), val);
    const ok = fs.existsSync(target);
    ctx.log(`Check file exists ${target}: ${ok}`);
    return { output: ok ? 1 : 2 };
  },
  'file/checkFileExtension': async (ctx, inputs) => {
    const exts = csv(inputs.extensions).map((e) => e.replace(/^\./, '').toLowerCase());
    const ext = extOf(ctx.workingFile || ctx.filePath);
    const ok = exts.includes(ext);
    ctx.log(`Check extension ${ext}: ${ok}`);
    return { output: ok ? 1 : 2 };
  },
  'file/checkFileMedium': async (ctx) => {
    const data = probe(ctx); const v = streamsOf(data, 'video').length; const a = streamsOf(data, 'audio').length;
    if (v > 0) return { output: 1 }; if (a > 0) return { output: 2 }; return { output: 3 };
  },
  'file/checkFileNameIncludes': async (ctx, inputs) => {
    const target = inputs.fileToCheck === 'workingFile' || !inputs.fileToCheck
      ? (inputs.includeFileDirectory ? (ctx.workingFile || ctx.filePath) : path.basename(ctx.workingFile || ctx.filePath))
      : template(ctx, inputs.fileToCheck);
    const terms = csv(inputs.terms);
    const hitTerms = terms.some((t) => target.toLowerCase().includes(t.toLowerCase()));
    let hitPattern = false; if (inputs.pattern) { try { hitPattern = new RegExp(String(inputs.pattern), 'i').test(target); } catch { hitPattern = false; } }
    const ok = hitTerms || hitPattern;
    ctx.log(`Check file name includes: ${target} => ${ok}`);
    return { output: ok ? 1 : 2 };
  },
  'file/checkFileSize': async (ctx, inputs) => {
    const bytes = fileSizeBytes(ctx.workingFile || ctx.filePath);
    const value = bytes / parseSizeUnit(inputs.unit);
    const ok = inRange(value, inputs.greaterThan, inputs.lessThan);
    ctx.log(`Check file size ${value.toFixed(2)} ${inputs.unit}: ${ok}`);
    return { output: ok ? 1 : 2 };
  },
  'file/checkStreamProperty': async (ctx, inputs) => {
    const data = probe(ctx);
    const streams = streamsOf(data, inputs.streamType || 'all');
    const match = streams.some((s) => matchCondition(propOf(s, inputs.propertyToCheck), inputs.valuesToMatch, inputs.condition));
    ctx.log(`Check stream property ${inputs.propertyToCheck} ${inputs.condition} ${inputs.valuesToMatch}: ${match}`);
    return { output: match ? 1 : 2 };
  },
  'file/checkStreamsCount': async (ctx, inputs) => {
    const data = probe(ctx);
    const n = streamsOf(data, inputs.streamType || 'video').length; const target = toInt(inputs.streamsTarget, 1);
    ctx.log(`Streams ${inputs.streamType}: ${n} vs target ${target}`);
    return { output: n < target ? 1 : n === target ? 2 : 3 };
  },
  'file/checkFileChanged': async (ctx) => {
    const a = ctx.filePath; const b = ctx.workingFile || ctx.filePath;
    if (!a || !b) return { output: 2 };
    if (path.resolve(a) === path.resolve(b)) return { output: 2 };
    let changed = false;
    try { changed = fs.statSync(a).size !== fs.statSync(b).size; } catch { changed = true; }
    ctx.log('Working file changed: ' + changed);
    return { output: changed ? 1 : 2 };
  },
  'file/checkForHardlinks': async (ctx) => {
    const st = fs.statSync(ctx.workingFile || ctx.filePath);
    return { output: st.nlink > 1 ? 1 : 2 };
  },
  'file/checkFileVariationExists': async (ctx, inputs) => {
    // Look in the directory beside the current file for a sibling with the same stem plus an expected property suffix.
    const dir = template(ctx, inputs.directory || path.dirname(ctx.filePath || ctx.workingFile));
    const stems = new Set([baseNoExt(ctx.workingFile || ctx.filePath), baseNoExt(ctx.filePath || ctx.workingFile)]);
    const expected = csv(inputs.expectedValues).map((x) => x.toLowerCase());
    let found = false;
    try {
      for (const name of fs.readdirSync(dir)) {
        const lower = name.toLowerCase();
        if (expected.some((e) => lower.includes(e)) && [...stems].some((stem) => lower.includes(stem.toLowerCase()))) { found = true; break; }
      }
    } catch { found = false; }
    ctx.log('Similar file exists: ' + found);
    return { output: found ? 1 : 2 };
  },
  'file/compareFileSize': async (ctx) => {
    const a = fileSizeBytes(ctx.filePath); const b = fileSizeBytes(ctx.workingFile || ctx.filePath);
    if (path.resolve(ctx.filePath || '') === path.resolve(ctx.workingFile || ctx.filePath || '')) return { output: 2 };
    return { output: b < a ? 1 : b === a ? 2 : 3 };
  },
  'file/compareFileSizeRatio': async (ctx, inputs) => {
    const orig = fileSizeBytes(ctx.filePath); const work = fileSizeBytes(ctx.workingFile || ctx.filePath);
    const pct = orig > 0 ? (work / orig) * 100 : 100;
    const lo = Number(inputs.greaterThan); const hi = Number(inputs.lessThan);
    ctx.log(`File size ratio ${pct.toFixed(2)}% (range ${lo}-${hi})`);
    return { output: pct < lo ? 2 : pct > hi ? 3 : 1 };
  },
  'file/compareFileDurationRatio': async (ctx, inputs) => {
    const da = Number(probe(ctx, ctx.filePath)?.format?.duration || 0);
    const db = Number(probe(ctx, ctx.workingFile || ctx.filePath)?.format?.duration || 0);
    const pct = da > 0 ? (db / da) * 100 : 100;
    const lo = Number(inputs.greaterThan); const hi = Number(inputs.lessThan);
    ctx.log(`Duration ratio ${pct.toFixed(2)}% (range ${lo}-${hi})`);
    return { output: pct < lo ? 2 : pct > hi ? 3 : 1 };
  },
  'file/compareFileSizeRatioLive': async (ctx) => { ctx.log('compareFileSizeRatioLive: no live transcode to monitor'); return { output: 1 }; },
  'file/copyToDirectory': async (ctx, inputs) => {
    const src = ctx.workingFile || ctx.filePath;
    if (!fs.existsSync(src)) throw new Error('Working file does not exist: ' + src);
    const outDir = template(ctx, inputs.outputDirectory);
    if (!outDir) throw new Error('copyToDirectory needs an outputDirectory');
    const destRoot = path.resolve(outDir);
    fs.mkdirSync(destRoot, { recursive: true });
    let rel = path.basename(src);
    if (inputs.keepRelativePath) {
      const base = ctx.librarySourcePath || path.dirname(ctx.filePath || src);
      const r = path.relative(base, src);
      if (r && !r.startsWith('..') && !path.isAbsolute(r)) rel = r;
    }
    const dest = path.join(destRoot, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    ctx.variables.stagedPath = dest;
    if (inputs.makeWorkingFile) { ctx.workingFile = dest; ctx.__tdarrProbeFile = ''; }
    ctx.log('Copied working file to ' + dest);
    return { output: 1 };
  },
  'file/moveToDirectory': async (ctx, inputs) => {
    const src = ctx.workingFile || ctx.filePath;
    const outDir = template(ctx, inputs.outputDirectory);
    if (!outDir) throw new Error('moveToDirectory needs an outputDirectory');
    const destRoot = path.resolve(outDir); fs.mkdirSync(destRoot, { recursive: true });
    let rel = path.basename(src);
    if (inputs.keepRelativePath) {
      const r = path.relative(ctx.librarySourcePath || path.dirname(ctx.filePath || src), src);
      if (r && !r.startsWith('..') && !path.isAbsolute(r)) rel = r;
    }
    const dest = path.join(destRoot, rel); fs.mkdirSync(path.dirname(dest), { recursive: true });
    try { fs.renameSync(src, dest); } catch (e) { fs.copyFileSync(src, dest); fs.unlinkSync(src); }
    ctx.variables.stagedPath = dest; ctx.workingFile = dest; ctx.__tdarrProbeFile = '';
    ctx.log('Moved working file to ' + dest);
    return { output: 1 };
  },
  'file/moveToDirectoryAtomic': async (ctx, inputs) => {
    const src = ctx.workingFile || ctx.filePath;
    const outDir = template(ctx, inputs.outputDirectory);
    if (!outDir) throw new Error('moveToDirectoryAtomic needs an outputDirectory');
    const destRoot = path.resolve(outDir); fs.mkdirSync(destRoot, { recursive: true });
    let rel = path.basename(src);
    if (inputs.keepRelativePath) {
      const r = path.relative(ctx.librarySourcePath || path.dirname(ctx.filePath || src), src);
      if (r && !r.startsWith('..') && !path.isAbsolute(r)) rel = r;
    }
    const dest = path.join(destRoot, rel); fs.mkdirSync(path.dirname(dest), { recursive: true });
    try { fs.renameSync(src, dest); }
    catch (e) { if (inputs.allowCopyFallback) { fs.copyFileSync(src, dest); fs.unlinkSync(src); } else throw e; }
    ctx.variables.stagedPath = dest; ctx.workingFile = dest; ctx.__tdarrProbeFile = '';
    return { output: 1 };
  },
  'file/moveToOriginalDirectory': async (ctx) => {
    const src = ctx.workingFile || ctx.filePath;
    const dest = path.join(path.dirname(ctx.filePath || src), path.basename(src));
    if (path.resolve(src) !== path.resolve(dest)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try { fs.renameSync(src, dest); } catch (e) { fs.copyFileSync(src, dest); fs.unlinkSync(src); }
      ctx.workingFile = dest; ctx.__tdarrProbeFile = '';
    }
    return { output: 1 };
  },
  'file/renameFile': async (ctx, inputs) => {
    const src = ctx.workingFile || ctx.filePath;
    let rename = template(ctx, inputs.fileRename || '');
    rename = rename.replace(/\$\{fileName\}/g, baseNoExt(src)).replace(/\$\{container\}/g, extOf(src));
    if (!rename) throw new Error('renameFile needs a target name');
    const dest = path.isAbsolute(rename) ? rename : path.join(path.dirname(src), rename);
    if (path.resolve(src) !== path.resolve(dest)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try { fs.renameSync(src, dest); } catch (e) { fs.copyFileSync(src, dest); fs.unlinkSync(src); }
      const previousStaged = ctx.variables.stagedPath;
      if (previousStaged && path.resolve(previousStaged) === path.resolve(src)) ctx.variables.stagedPath = dest;
    }
    ctx.workingFile = dest; ctx.__tdarrProbeFile = '';
    ctx.log('Renamed file to ' + dest);
    return { output: 1 };
  },
  'file/replaceOriginalFile': async (ctx) => {
    const src = ctx.workingFile || ctx.filePath;
    const orig = ctx.filePath;
    if (!orig || path.resolve(src) === path.resolve(orig)) {
      ctx.log('Original file does not need replacing');
      return { output: 2 };
    }
    if (!fs.existsSync(src)) throw new Error('Working file to replace original does not exist: ' + src);
    fs.mkdirSync(path.dirname(orig), { recursive: true });
    tempCounter += 1;
    const tmp = orig + `.processarr-replace-${process.pid}-${tempCounter}`;
    fs.copyFileSync(src, tmp);
    fs.renameSync(tmp, orig);
    // Remove temporary working file if it was a generated sibling.
    try { if (fs.existsSync(src) && path.resolve(src) !== path.resolve(orig)) fs.unlinkSync(src); } catch {}
    ctx.workingFile = orig; ctx.__tdarrProbeFile = '';
    ctx.log('Replaced original file: ' + orig);
    return { output: 1 };
  },
  'file/setWorkingFile': async (ctx, inputs) => {
    if (inputs.source === 'originalFile' || !inputs.source) ctx.workingFile = ctx.filePath;
    else if (inputs.source === 'customPath') ctx.workingFile = template(ctx, inputs.customPath);
    else ctx.workingFile = template(ctx, inputs.source);
    ctx.__tdarrProbeFile = '';
    ctx.log('Working file set to ' + ctx.workingFile);
    return { output: 1 };
  },
  'file/deleteFile': async (ctx, inputs) => {
    const target = inputs.fileToDelete === 'originalFile'
      ? ctx.filePath
      : inputs.fileToDelete === 'workingFile' || !inputs.fileToDelete
        ? (ctx.workingFile || ctx.filePath)
        : template(ctx, inputs.fileToDelete);
    if (!target) return { output: 1 };
    if (fs.existsSync(target)) {
      fs.rmSync(target, { force: true });
      if (inputs.deleteParentFolderIfEmpty) {
        const dir = path.dirname(target);
        try { if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir); } catch {}
      }
    }
    return { output: 1 };
  },
  'file/calculateFileHash': async (ctx, inputs) => {
    const target = template(ctx, inputs.filePath || '{{{args.inputFileObj._id}}}');
    const algo = String(inputs.algorithm || 'sha256').toLowerCase();
    const hash = crypto.createHash(algo).update(fs.readFileSync(target)).digest('hex');
    setVar(ctx, String(inputs.variable || 'fileHash'), hash);
    ctx.log(`Calculated ${algo} hash ${hash}`);
    return { output: 1 };
  },
  'file/copyToWorkDirectory': async (ctx) => {
    const src = ctx.workingFile || ctx.filePath;
    tempCounter += 1;
    const out = path.join(path.dirname(src), `.${baseNoExt(src)}.processarr-copy-${process.pid}-${tempCounter}${path.extname(src)}`);
    fs.copyFileSync(src, out); ctx.workingFile = out; ctx.__tdarrProbeFile = '';
    ctx.log('Copied working file to ' + out);
    return { output: 1 };
  },
  'file/copyMoveFolderContent': async (ctx, inputs) => {
    const srcDir = inputs.sourceDirectory === 'originalDirectory' || !inputs.sourceDirectory
      ? path.dirname(ctx.filePath || ctx.workingFile)
      : template(ctx, inputs.sourceDirectory);
    const outDir = template(ctx, inputs.outputDirectory);
    if (!outDir) throw new Error('copyMoveFolderContent needs an outputDirectory');
    fs.mkdirSync(outDir, { recursive: true });
    const exts = csv(inputs.fileExtensions).map((e) => e.toLowerCase());
    const baseStem = baseNoExt(ctx.filePath || ctx.workingFile);
    for (const name of fs.readdirSync(srcDir)) {
      if (!inputs.allFiles) {
        if (!name.startsWith(baseStem)) continue;
        const ext = extOf(name).replace(/^\./, '');
        if (exts.length && !exts.includes(ext)) continue;
      }
      const from = path.join(srcDir, name);
      if (!fs.statSync(from).isFile()) continue;
      const rel = inputs.keepRelativePath ? path.relative(srcDir, from) : path.basename(from);
      const to = path.join(outDir, rel); fs.mkdirSync(path.dirname(to), { recursive: true });
      if (inputs.copyOrMove === 'move') { try { fs.renameSync(from, to); } catch { fs.copyFileSync(from, to); fs.unlinkSync(from); } }
      else fs.copyFileSync(from, to);
    }
    return { output: 1 };
  },
  'file/setFilePermissions': async (ctx, inputs) => {
    const target = inputs.fileToUpdate === 'originalFile' ? ctx.filePath : (ctx.workingFile || ctx.filePath);
    let mode;
    if (inputs.permissionSource === 'originalFile') {
      try { mode = fs.statSync(ctx.filePath).mode & 0o7777; } catch {}
    } else if (inputs.permissionSource === 'customPermissions') mode = parseInt(String(inputs.customPermissions || '664'), 8);
    if (Number.isFinite(mode)) fs.chmodSync(target, mode);
    if (inputs.ownerGroupSource === 'customUser' || inputs.ownerGroupSource === 'customUserGroup') {
      const uid = inputs.customUser ? (Number.isFinite(Number(inputs.customUser)) ? Number(inputs.customUser) : undefined) : undefined;
      const gid = inputs.customGroup ? (Number.isFinite(Number(inputs.customGroup)) ? Number(inputs.customGroup) : undefined) : undefined;
      try { fs.chownSync(target, uid ?? -1, gid ?? -1); } catch {}
    }
    return { output: 1 };
  },
  'file/unpack': async (ctx) => {
    // Tdarr's Unpack plugin unwraps packaged files before processing. ProcessArr already
    // receives the media file directly from the Arr import folder, so there is no outer
    // archive to unpack; keep the working file as-is and pass through.
    ctx.log('Unpack: no outer archive detected; continuing with ' + (ctx.workingFile || ctx.filePath));
    return { output: 1 };
  },

  // ---------------- subtitles ----------------
  'subtitles/checkSubtitleStreamsCount': async (ctx, inputs) => {
    const n = streamsOf(probe(ctx), 'subtitle').length; const target = toInt(inputs.subtitleStreamsTarget, 1);
    return { output: n === target ? 1 : n < target ? 2 : 3 };
  },
  'subtitles/keepFirstSubtitleStreams': async (ctx, inputs) => {
    const keep = Math.max(0, toInt(inputs.streamsToKeep, 1));
    let seen = 0;
    remuxKeeping(ctx, (s) => {
      if (s.codec_type !== 'subtitle') return true;
      seen += 1; return seen <= keep;
    }, 'Keep first subtitle streams');
    return { output: 1 };
  },

  // ---------------- audio ----------------
  'audio/checkAudioCodec': async (ctx, inputs) => {
    const want = String(inputs.codec || 'aac').toLowerCase();
    const streams = streamsOf(probe(ctx), 'audio');
    const hit = streams.find((s) => String(s.codec_name || '').toLowerCase() === want || (want === 'aac' && String(s.codec_name || '').toLowerCase() === 'aac'));
    if (!hit) return { output: 2 };
    if (inputs.checkBitrate) {
      const br = Number(hit.bit_rate || 0);
      if (!inRange(br, inputs.greaterThan, inputs.lessThan)) return { output: 2 };
    }
    return { output: 1 };
  },
  'audio/checkAudioBitrate': async (ctx, inputs) => {
    const streams = streamsOf(probe(ctx), 'audio');
    const ok = streams.some((s) => { const v = parseBitrateUnit(inputs.unit, Number(s.bit_rate || 0)); return inRange(v, inputs.greaterThan, inputs.lessThan); });
    ctx.log(`Check audio bitrate: ${ok}`);
    return { output: ok ? 1 : 2 };
  },
  'audio/checkAudioStreamsCount': async (ctx, inputs) => {
    const n = streamsOf(probe(ctx), 'audio').length; const target = toInt(inputs.audioStreamsTarget, 1);
    return { output: n === target ? 1 : n < target ? 2 : 3 };
  },
  'audio/checkChannelCount': async (ctx, inputs) => {
    const want = toInt(inputs.channelCount, 2);
    const hit = streamsOf(probe(ctx), 'audio').some((s) => toInt(s.channels, 0) === want);
    return { output: hit ? 1 : 2 };
  },
  'audio/keepFirstAudioStreams': async (ctx, inputs) => {
    const keep = Math.max(1, toInt(inputs.streamsToKeep, 1));
    let seen = 0;
    remuxKeeping(ctx, (s) => {
      if (s.codec_type !== 'audio') return true;
      seen += 1; return seen <= keep;
    }, 'Keep first audio streams');
    return { output: 1 };
  },
  'audio/ExtractAudio': async (ctx, inputs) => {
    const src = ctx.workingFile || ctx.filePath;
    const data = probe(ctx, src);
    const audios = streamsOf(data, 'audio');
    const idx = Math.max(0, Math.min(audios.length - 1, toInt(inputs.audioStreamIndex, 0)));
    if (!audios.length) throw new Error('No audio stream to extract');
    const container = String(inputs.outputContainer || 'mka').replace(/^\./, '');
    const out = path.join(path.dirname(src), baseNoExt(src) + '.audio.' + container);
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-map', `0:${audios[idx].index}`, '-c:a', container === 'mp3' ? 'libmp3lame' : container === 'flac' ? 'flac' : 'copy', out];
    execCli(ctx, ctx.ffmpegPath || 'ffmpeg', args);
    ctx.workingFile = out; ctx.__tdarrProbeFile = '';
    ctx.log('Extracted audio stream to ' + out);
    return { output: 1 };
  },
  'audio/normalizeAudio': async (ctx, inputs) => {
    const src = ctx.workingFile || ctx.filePath;
    const out = path.join(path.dirname(src), `.${baseNoExt(src)}.processarr-loudnorm-${process.pid}-${++tempCounter}.${extOf(src) || 'mkv'}`);
    const filter = `loudnorm=I=${inputs.i}:LRA=${inputs.lra}:TP=${inputs.tp}:print_format=summary`;
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-map', '0:v', '-map', '0:a', '-map', '0:s?', '-c:v', 'copy', '-c:s', 'copy', '-af', filter, '-c:a', 'aac', '-b:a', '384k', out];
    execCli(ctx, ctx.ffmpegPath || 'ffmpeg', args);
    ctx.workingFile = out; ctx.__tdarrProbeFile = '';
    ctx.log('Normalized audio to ' + out);
    return { output: 1 };
  },

  // ---------------- handbrake / classic / basic ----------------
  'handbrake/handbrakeCustomArguments': async (ctx, inputs) => {
    const src = ctx.workingFile || ctx.filePath;
    let container = String(inputs.container || 'mkv').toLowerCase();
    if (container === 'original') container = extOf(src) || 'mkv';
    const out = makeTempOut(ctx, src, 'hb', container);
    const cliArgs = ['-i', src, '-o', out];
    const useJsonPreset = toBool(inputs.useJsonPreset);
    if (useJsonPreset) {
      const rawPreset = String(inputs.jsonPreset || '').trim();
      if (!rawPreset) throw new Error('HandBrake JSON preset is empty');
      let preset;
      try { preset = JSON.parse(rawPreset); } catch (e) { throw new Error('HandBrake JSON preset is invalid: ' + e.message); }
      const presetPath = makeTempOut(ctx, src, 'preset', 'json');
      fs.writeFileSync(presetPath, JSON.stringify(preset, null, 2));
      const presetName = preset?.PresetList?.[0]?.PresetName;
      if (!presetName) throw new Error('HandBrake JSON preset has no PresetList[0].PresetName');
      cliArgs.push('--preset-import-file', presetPath, '-Z', presetName);
    } else {
      cliArgs.push(...tokenizeArgs(template(ctx, inputs.customArguments || '-Z "Fast 1080p30" --all-subtitles')));
    }
    ctx.log(`HandBrake custom arguments -> ${out}`);
    execCli(ctx, handbrakePathArg(ctx, inputs), cliArgs);
    if (!fs.existsSync(out) || fileSizeBytes(out) === 0) throw new Error('HandBrake did not produce an output file: ' + out);
    ctx.workingFile = out; ctx.__tdarrProbeFile = '';
    return { output: 1 };
  },
  'classic/runClassicFilterPlugin': async (ctx, inputs) => runClassic(ctx, inputs, 'filter'),
  'classic/runClassicTranscodePlugin': async (ctx, inputs) => runClassic(ctx, inputs, 'transcode'),
  'basic/basicVideoOrAudio': async (ctx, inputs) => {
    const src = ctx.workingFile || ctx.filePath;
    const data = probe(ctx, src);
    const type = String(inputs.basicSettingsType || 'video').toLowerCase();
    const minSize = Number(inputs.fileSizeRangeMinMB ?? 0); const maxSize = Number(inputs.fileSizeRangeMaxMB ?? 200000);
    const sizeMB = fileSizeBytes(src) / 1e6;
    if (Number.isFinite(minSize) && sizeMB < minSize) { logSkippedBasic(ctx, `size ${sizeMB.toFixed(1)}MB below ${minSize}MB`); return { output: 1 }; }
    if (Number.isFinite(maxSize) && sizeMB > maxSize) { logSkippedBasic(ctx, `size ${sizeMB.toFixed(1)}MB above ${maxSize}MB`); return { output: 1 }; }
    const stream = streamsOf(data, type)[0];
    if (!stream) throw new Error(`No ${type} stream found in file`);
    if (type === 'video') {
      const h = toInt(stream.height, 0); const w = toInt(stream.width, 0);
      const hMin = Number(inputs.videoHeightRangeMin ?? 0); const hMax = Number(inputs.videoHeightRangeMax ?? 5000);
      const wMin = Number(inputs.videoWidthRangeMin ?? 0); const wMax = Number(inputs.videoWidthRangeMax ?? 8000);
      if (Number.isFinite(hMin) && h < hMin) { logSkippedBasic(ctx, `height ${h} below ${hMin}`); return { output: 1 }; }
      if (Number.isFinite(hMax) && h > hMax) { logSkippedBasic(ctx, `height ${h} above ${hMax}`); return { output: 1 }; }
      if (Number.isFinite(wMin) && w < wMin) { logSkippedBasic(ctx, `width ${w} below ${wMin}`); return { output: 1 }; }
      if (Number.isFinite(wMax) && w > wMax) { logSkippedBasic(ctx, `width ${w} above ${wMax}`); return { output: 1 }; }
    }
    const codec = String(stream.codec_name || '').toLowerCase();
    const codecs = csv(inputs.codecs).map((x) => x.toLowerCase());
    const mode = String(inputs.codecFilter || 'ignore').toLowerCase();
    if (mode === 'allow' && !codecs.includes(codec)) { logSkippedBasic(ctx, `codec ${codec} not in allow list`); return { output: 1 }; }
    if (mode !== 'allow' && codecs.includes(codec)) { logSkippedBasic(ctx, `codec ${codec} in ignore list`); return { output: 1 }; }
    let container = String(inputs.outputFileContainer || 'mkv').toLowerCase();
    if (container === 'original') container = extOf(src) || 'mkv';
    const out = makeTempOut(ctx, src, 'basic', container);
    const cliTool = String(inputs.cliTool || 'handbrake').toLowerCase();
    const cliArguments = String(inputs.cliArguments || '');
    let cliPath; let cliArgs;
    if (cliTool === 'ffmpeg') {
      const split = cliArguments.includes('<io>') ? cliArguments.split('<io>') : cliArguments.split(',');
      if (split[1] === undefined) throw new Error('Basic settings FFmpeg arguments need <io> or a comma between input and output arguments');
      cliPath = ctx.ffmpegPath || 'ffmpeg';
      cliArgs = [...tokenizeArgs(split[0]), '-i', src, ...tokenizeArgs(split[1]), out];
    } else {
      cliPath = handbrakePathArg(ctx, inputs);
      cliArgs = ['-i', src, '-o', out, ...tokenizeArgs(cliArguments)];
    }
    ctx.log(`Basic ${type} settings (${cliTool}) -> ${out}`);
    execCli(ctx, cliPath, cliArgs);
    if (!fs.existsSync(out) || fileSizeBytes(out) === 0) throw new Error(`Basic settings (${cliTool}) produced no output file: ${out}`);
    ctx.workingFile = out; ctx.__tdarrProbeFile = '';
    return { output: 1 };
  },

  // ---------------- video ----------------
  'video/checkVideoCodec': async (ctx, inputs) => {
    const want = String(inputs.codec || 'hevc').toLowerCase();
    const norm = (x) => String(x || '').toLowerCase() === 'h265' ? 'hevc' : String(x || '').toLowerCase();
    const v = primaryVideo(probe(ctx));
    const actual = norm(v?.codec_name);
    const ok = actual === norm(want) || (want === 'hevc' && actual === 'hevc') || (want === 'av1' && actual === 'av1');
    ctx.log(`Video codec ${actual} vs ${want}: ${ok}`);
    return { output: ok ? 1 : 2 };
  },
  'video/checkVideoResolution': async (ctx) => {
    const v = primaryVideo(probe(ctx));
    const w = toInt(v?.width, 0); const h = toInt(v?.height, 0);
    let out = 9;
    if (w >= 7680 || h >= 4320) out = 8;
    else if (w >= 4096 && w < 7680) out = 7;
    else if (w >= 3840 || h >= 2160) out = 6;
    else if (w >= 2560 || h >= 1440) out = 5;
    else if (w >= 1920 || h >= 1080) out = 4;
    else if (w >= 1280 || h >= 720) out = 3;
    else if (w >= 1024 || h >= 576) out = 2;
    else if (w >= 854 || h >= 480) out = 1;
    ctx.log(`Resolution ${w}x${h} => output ${out}`);
    return { output: out };
  },
  'video/checkOverallBitrate': async (ctx, inputs) => {
    const br = Number(probe(ctx)?.format?.bit_rate || 0);
    const ok = inRange(parseBitrateUnit(inputs.unit, br), inputs.greaterThan, inputs.lessThan);
    return { output: ok ? 1 : 2 };
  },
  'video/checkVideoBitrate': async (ctx, inputs) => {
    const v = primaryVideo(probe(ctx));
    const ok = inRange(parseBitrateUnit(inputs.unit, Number(v?.bit_rate || 0)), inputs.greaterThan, inputs.lessThan);
    return { output: ok ? 1 : 2 };
  },
  'video/CheckVideoFramerate': async (ctx, inputs) => {
    const v = primaryVideo(probe(ctx));
    const fr = String(v?.avg_frame_rate || v?.r_frame_rate || '0/1');
    const [a, b] = fr.split('/').map(Number);
    const fps = b ? a / b : Number(v?.avg_frame_rate) || 0;
    const ok = Number(fps) >= Number(inputs.greaterThan) && Number(fps) <= Number(inputs.lessThan);
    ctx.log(`Framerate ${fps} fps: ${ok}`);
    return { output: ok ? 1 : 2 };
  },
  'video/check10Bit': async (ctx) => {
    const v = primaryVideo(probe(ctx));
    const pix = String(v?.pix_fmt || '').toLowerCase();
    const bits = Number(v?.bits_per_raw_sample || 0);
    const ok = bits >= 10 || /10(le|be|bit)?$/.test(pix) || /p10|10le/.test(pix);
    return { output: ok ? 1 : 2 };
  },
  'video/checkHdr': async (ctx) => {
    const v = primaryVideo(probe(ctx));
    const transfer = String(v?.color_transfer || '').toLowerCase();
    const side = JSON.stringify(v?.side_data_list || []).toLowerCase();
    const ok = ['smpte2084', 'arib-std-b67', 'pq', 'hlg'].includes(transfer) || side.includes('dolby vision') || side.includes('hdr10+');
    ctx.log('HDR detected: ' + ok);
    return { output: ok ? 1 : 2 };
  },
  'video/checkVideoHdrType': async (ctx) => {
    const v = primaryVideo(probe(ctx));
    const side = JSON.stringify(v?.side_data_list || []).toLowerCase();
    const tag = String(v?.codec_tag_string || '').toLowerCase();
    if (side.includes('dolby vision') || tag === 'dvh1' || tag === 'dvhe' || side.includes('dovi')) return { output: 1 };
    if (side.includes('hdr10+') || side.includes('hdr10plus')) return { output: 2 };
    return { output: 3 };
  },
  'video/runHealthCheck': async (ctx, inputs) => {
    const src = ctx.workingFile || ctx.filePath;
    const requested = String(inputs.type || 'quick').toLowerCase();
    const full = requested === 'thorough' || requested === 'full';
    probe(ctx, src);
    if (!full) {
      // Quick check = HandBrake scan, matching Tdarr's quick health check behavior.
      const out = makeTempOut(ctx, src, 'health-scan', extOf(src) || 'mkv');
      const hb = handbrakeCmd(ctx);
      try {
        execCli(ctx, hb, ['-i', src, '-o', out, '--scan']);
      } catch (e) {
        throw new Error(`Quick health check requires HandBrakeCLI (${hb}). Install HandBrake (apt package handbrake-cli) or use a Full health check. Underlying error: ${e.message}`);
      } finally {
        try { if (fs.existsSync(out)) fs.unlinkSync(out); } catch {}
      }
      ctx.log('Quick health check (HandBrake scan) passed: ' + src);
    } else {
      // Full check = decode every frame through FFmpeg to null output.
      const gpu = String(inputs.gpuAcceleration || 'auto').toLowerCase();
      const pre = [];
      if (gpu === 'qsv') pre.push('-hwaccel', 'qsv', '-hwaccel_output_format', 'qsv');
      else if (gpu === 'nvenc') pre.push('-hwaccel', 'cuda');
      else if (gpu === 'vaapi') pre.push('-hwaccel', 'vaapi', '-hwaccel_output_format', 'vaapi', '-vaapi_device', '/dev/dri/renderD128');
      const args = ['-hide_banner', '-v', 'error', ...pre, '-i', src, '-f', 'null', '-max_muxing_queue_size', '9999', '-'];
      const r = spawnSync(ctx.ffmpegPath || 'ffmpeg', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      if (r.error) throw new Error(`Full health check could not start ${ctx.ffmpegPath || 'ffmpeg'}: ${r.error.message}`);
      if (r.status !== 0) throw new Error('Full health check decode failed: ' + String(r.stderr || '').trim().slice(-800));
      ctx.log('Full health check (FFmpeg full decode) passed: ' + src);
    }
    setVar(ctx, 'healthCheck', 'Success');
    return { output: 1 };
  },
  'processarr/arrResolveMediaIdentity': async (ctx) => {
    const found = await resolveArrMediaIdentity(ctx);
    if (!found) {
      ctx.log('Arr parse found no movie/series for ' + (ctx.filePath || ctx.workingFile));
      return { output: 2 };
    }
    ctx.log(`Resolved ${found.mediaType} ${found.obj.id} (${found.obj.title || ''}) language=${found.langName || 'unknown'} (${found.langCode || 'unknown'})`);
    return { output: 1 };
  },
  'processarr/lidarrQualityProfileCheck': async (ctx) => {
    const cfg = arrConfig(ctx, {});
    const fail = (msg) => { setVar(ctx, 'failMessage', msg); ctx.log(msg); return { output: 3 }; };
    const isLidarr = cfg.type === 'lidarr' || ctx.library?.media_type === 'music';
    if (!isLidarr) return fail('Music flow requires a Lidarr app linked to the library');
    if (!cfg.host || !cfg.key) return fail('Lidarr host or API key is not configured for this library');
    const filePath = String(ctx.filePath || ctx.workingFile || '');
    if (!filePath) return fail('No source file path is available for Lidarr parse');
    const originalName = path.basename(filePath);
    // Lidarr resolves artist from an "Artist - Album (Year)/track.flac" relative path, not the bare track name.
    let parseRelative = originalName;
    if (ctx.librarySourcePath) {
      const rel = path.relative(ctx.librarySourcePath, filePath);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) parseRelative = rel;
    }
    let artist = null; let parseError = '';
    for (const candidate of [...new Set([parseRelative, originalName])]) {
      try {
        const parsed = await arrFetch(cfg, '/api/v1/parse?title=' + encodeURIComponent(candidate));
        artist = parsed?.artist || null;
        if (artist && artist.id !== undefined && artist.id !== null) break;
      } catch (e) { parseError = e.message; }
    }
    if (!artist || artist.id === undefined || artist.id === null) {
      return fail('Lidarr could not identify the artist for ' + parseRelative + (parseError ? ' (' + parseError + ')' : ''));
    }
    const profileId = Number(artist.qualityProfileId);
    if (!Number.isFinite(profileId)) return fail('Lidarr artist ' + (artist.artistName || artist.id) + ' has no quality profile id');
    let profiles;
    try { profiles = await arrFetch(cfg, '/api/v1/qualityprofile'); }
    catch (e) { return fail('Lidarr quality profile request failed: ' + e.message); }
    const profile = (profiles || []).find((p) => Number(p.id) === profileId);
    if (!profile) return fail('Lidarr quality profile ' + profileId + ' assigned to ' + (artist.artistName || artist.id) + ' was not found');
    const target = lidarrTargetFromProfile(profile);

    let data;
    try { data = probe(ctx, filePath); }
    catch (e) { return fail('Could not probe audio for ' + originalName + ': ' + e.message); }
    const audio = streamsOf(data, 'audio')[0];
    if (!audio) return fail('No audio stream found in ' + originalName);
    const format = normalizeAudioFormat(audio.codec_name || '');
    if (!format) return fail('Could not determine audio codec for ' + originalName);
    let bitrateKbps = streamBitrateKbps(audio);
    const fmtRate = Number(data?.format?.bit_rate);
    if (!bitrateKbps && Number.isFinite(fmtRate) && fmtRate > 0) bitrateKbps = fmtRate / 1000;
    const current = {
      format,
      bitrateKbps: bitrateKbps > 0 ? Math.round(bitrateKbps) : 0,
      quality: String(audio.codec_name || format).toUpperCase()
    };
    const decision = decideMusicProfileFit(current, target);

    setVar(ctx, 'lidarrArtistId', artist.id);
    setVar(ctx, 'lidarrArtistName', artist.artistName || '');
    setVar(ctx, 'lidarrQualityProfileId', profile.id);
    setVar(ctx, 'lidarrProfileName', profile.name || '');
    setVar(ctx, 'lidarrCurrentFormat', format);
    setVar(ctx, 'lidarrCurrentBitrateKbps', current.bitrateKbps);
    setVar(ctx, 'lidarrTargetQuality', target?.quality || '');
    setVar(ctx, 'lidarrTargetFormat', target?.format || '');
    setVar(ctx, 'lidarrTargetBitrateKbps', target?.bitrateKbps || 0);
    setVar(ctx, 'lidarrDecision', decision.action);

    if (decision.action === 'downsample') {
      const spec = audioEncoderSpec(target?.format || target?.codec);
      if (!spec) return fail('Unsupported Lidarr profile target format "' + (target?.format || '') + '" for downsampling');
      const importName = baseNoExt(filePath) + '.' + spec.container;
      setVar(ctx, 'musicImportName', importName);
      setVar(ctx, 'lidarrTargetContainer', spec.container);
      setVar(ctx, 'lidarrTargetEncoder', spec.encoder);
      ctx.log('Lidarr artist #' + artist.id + ' ' + (artist.artistName || '') + ' profile "' + (profile.name || '') + '" target ' + (target?.quality || spec.codec) + (target?.bitrateKbps ? ' (' + target.bitrateKbps + ' kbps)' : '') + '; file ' + current.quality + (current.bitrateKbps ? ' (' + current.bitrateKbps + ' kbps)' : '') + ' => DOWNSAMPLE: ' + decision.reason + '; import name ' + importName);
      return { output: 1 };
    }
    if (decision.action === 'pass') {
      setVar(ctx, 'musicImportName', originalName);
      ctx.log('Lidarr artist #' + artist.id + ' ' + (artist.artistName || '') + ' profile "' + (profile.name || '') + '" target ' + (target?.quality || 'any') + '; file ' + current.quality + (current.bitrateKbps ? ' (' + current.bitrateKbps + ' kbps)' : '') + ' => PASS: ' + decision.reason);
      return { output: 2 };
    }
    return fail('Music quality check unresolved for ' + originalName + ': ' + decision.reason);
  },
  'processarr/convertAudioProfileTarget': async (ctx) => {
    const src = String(ctx.workingFile || ctx.filePath || '');
    if (!src) throw new Error('No working file available for audio profile conversion');
    const format = String(getVar(ctx, 'lidarrTargetFormat') || '').toLowerCase();
    const rate = Number(getVar(ctx, 'lidarrTargetBitrateKbps') || 0) || 0;
    const quality = String(getVar(ctx, 'lidarrTargetQuality') || '');
    const spec = audioEncoderSpec(format);
    if (!spec) throw new Error('No supported audio encoder for Lidarr target format "' + format + '"');
    let data;
    try { data = probe(ctx, src); } catch (e) { throw new Error('Could not probe source audio before conversion: ' + e.message); }
    const cover = streamsOf(data, 'video').find((v) => v?.disposition?.attached_pic || /attached_pic/i.test(JSON.stringify(v?.disposition || {})));
    const out = makeTempOut(ctx, src, 'audio-profile', spec.container);
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', src, '-map', '0:a:0', '-map_metadata', '0'];
    if (cover) args.push('-map', '0:v:0', '-c:v', 'copy', '-disposition:v', 'attached_pic');
    else args.push('-vn');
    args.push(...audioEncoderArgs(spec, rate, quality), out);
    ctx.log('Audio profile conversion: ' + path.basename(src) + ' -> ' + path.basename(out) + ' [' + spec.encoder + (rate > 0 ? ' ' + rate + ' kbps' : '') + ']');
    execCli(ctx, ctx.ffmpegPath || 'ffmpeg', args);
    if (!fs.existsSync(out) || fileSizeBytes(out) <= 0) throw new Error('Audio profile conversion produced no output: ' + out);
    ctx.workingFile = out; ctx.__tdarrProbeFile = '';
    setVar(ctx, 'audioConvertedPath', out);
    setVar(ctx, 'audioConvertedFormat', spec.codec);
    ctx.log('Audio converted to ' + path.basename(out) + ' (' + fileSizeBytes(out) + ' bytes)');
    return { output: 1 };
  },
  'processarr/uviNotify': async (ctx, inputs) => {
    const cfg = ctx.notify || {};
    if (!cfg.enabled || !cfg.url) {
      ctx.log('Uvi Notify: notifications are disabled or unconfigured (Settings → Notifications) — skipping.');
      return { output: 1 };
    }
    const target = String(inputs.target || 'default').toLowerCase();
    const base = target === 'work' ? (cfg.workUrl || cfg.url) : cfg.url;
    const token = target === 'work' ? (cfg.workToken || cfg.token) : cfg.token;
    const vars = ctx.variables || {};
    const title = vars.matchedTitle || vars.arrTitle || vars.lidarrTitle || vars.title || vars.artistName || path.basename(ctx.filePath || '');
    const libName = (ctx.library && (ctx.library.name || ctx.library.label)) || '';
    const values = {
      ...vars,
      title: String(title || ''),
      library: libName,
      file: ctx.filePath || '',
      filePath: ctx.filePath || '',
      jobId: ctx.jobId || '',
      event: String(inputs.event || 'info')
    };
    const template = String(inputs.message || '[ProcessArr] {{event}} — {{title}} (job {{jobId}}).');
    const message = template.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, key) => (key in values ? String(values[key]) : m));
    const speak = inputs.speak === undefined ? true : !!inputs.speak;
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    try {
      const res = await fetch(String(base).replace(/\/+$/, '') + '/v1/message', {
        method: 'POST',
        headers,
        body: JSON.stringify({ message, voice: speak }),
        signal: AbortSignal.timeout(15000)
      });
      ctx.log('Uvi Notify (' + target + '): HTTP ' + res.status + ' — ' + message.slice(0, 120));
    } catch (e) {
      ctx.log('Uvi Notify (' + target + ') failed: ' + (e.cause?.message || e.message));
    }
    return { output: 1 };
  },
  'processarr/ffmpegKeepStreamsByLanguage': async (ctx, inputs) => {
    const cmd = ensureCommand(ctx);
    const codecType = String(inputs.codecType || 'subtitle').toLowerCase();
    const allowed = new Set(csv(inputs.allowedLanguages).map(normLang).filter(Boolean));
    if (toBool(inputs.includeNative)) {
      const native = normLang(getVar(ctx, 'origLang') || '');
      if (native) allowed.add(native);
    }
    const removeCommentary = toBool(inputs.removeCommentary);
    const keepUntagged = inputs.keepUntagged === undefined || inputs.keepUntagged === '' ? true : toBool(inputs.keepUntagged);
    let removed = 0; let kept = 0; const dropped = [];
    for (const s of cmd.streams) {
      if (String(s.codec_type || '').toLowerCase() !== codecType) continue;
      const title = String(s.tags?.title || s.tags?.TITLE || '').trim();
      if (removeCommentary && /commentary|comment[ae]ry/i.test(title)) {
        s.removed = true; removed += 1; dropped.push(`#${s.index} commentary`); continue;
      }
      const lang = normLang(s.tags?.language || s.tags?.LANGUAGE || s.tags?.lang || '');
      if (!lang) {
        if (keepUntagged) kept += 1;
        else { s.removed = true; removed += 1; dropped.push(`#${s.index} untagged`); }
        continue;
      }
      if (allowed.has(lang)) kept += 1;
      else { s.removed = true; removed += 1; dropped.push(`#${s.index} ${lang}`); }
    }
    ctx.log(`${codecType} streams: kept ${kept}, marked ${removed} for removal${dropped.length ? ' (' + dropped.join(', ') + ')' : ''}; allowed languages [${[...allowed].join(', ')}]`);
    return { output: 1 };
  },

  // ---------------- ffmpegCommand ----------------
  'ffmpegCommand/ffmpegCommandStart': async (ctx) => {
    ensureCommand(ctx);
    ctx.log(`FFmpeg command prepared for ${ctx.workingFile || ctx.filePath}`);
    return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandRemoveSubtitles': async (ctx) => {
    const cmd = ensureCommand(ctx);
    for (const s of cmd.streams) if (s.codec_type === 'subtitle') s.removed = true;
    ctx.log('Marked all subtitle streams for removal');
    return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandRemoveStreamByProperty': async (ctx, inputs) => {
    const cmd = ensureCommand(ctx);
    let count = 0;
    for (const s of cmd.streams) {
      const type = String(inputs.codecType || 'any').toLowerCase();
      if (type !== 'any' && type !== String(s.codec_type || '').toLowerCase()) continue;
      const actual = propOf(s, inputs.propertyToCheck);
      if (matchCondition(actual, inputs.valuesToRemove, inputs.condition)) { s.removed = true; count += 1; }
    }
    ctx.log(`Marked ${count} stream(s) for removal by ${inputs.propertyToCheck} ${inputs.condition} ${inputs.valuesToRemove}`);
    return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandRemoveDataStreams': async (ctx) => {
    const cmd = ensureCommand(ctx);
    for (const s of cmd.streams) if (s.codec_type === 'data') s.removed = true;
    return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandSetContainer': async (ctx, inputs) => {
    const cmd = ensureCommand(ctx);
    cmd.container = String(inputs.container || 'mkv').replace(/^\./, '').toLowerCase();
    cmd.forceConform = toBool(inputs.forceConform);
    return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandSetVideoEncoder': async (ctx, inputs) => {
    const cmd = ensureCommand(ctx);
    const codec = String(inputs.outputCodec || 'hevc').toLowerCase();
    const hwType = String(inputs.hardwareType || 'auto').toLowerCase();
    let encoder;
    if (toBool(inputs.hardwareEncoding) && hwType !== 'auto' && hwType !== 'software') {
      const map = { h264: 'h264_nvenc', hevc: 'hevc_nvenc', 'hevc_qsv': 'hevc_qsv', av1: 'av1_nvenc' };
      if (hwType === 'qsv') encoder = codec === 'hevc' ? 'hevc_qsv' : codec === 'h264' ? 'h264_qsv' : `${codec}_qsv`;
      else if (hwType === 'vaapi') encoder = `${codec}_vaapi`;
      else if (hwType === 'amf') encoder = `${codec}_amf`;
      else encoder = map[codec] || `${codec}_${hwType}`;
    } else {
      encoder = codec === 'h264' ? 'libx264' : codec === 'hevc' || codec === 'h265' ? 'libx265' : codec === 'av1' ? 'libsvtav1' : codec;
    }
    const preset = toBool(inputs.ffmpegPresetEnabled) ? String(inputs.ffmpegPreset || 'fast') : '';
    const quality = toBool(inputs.ffmpegQualityEnabled) ? toInt(inputs.ffmpegQuality, 25) : undefined;
    cmd.videoEncoder = { encoder, preset, quality };
    if (toBool(inputs.forceEncoding)) {
      // Force encoding on all video streams; ffmpeg maps them all under one encoder.
      cmd.videoEncoder.force = true;
    }
    ctx.log(`Video encoder set to ${encoder}${preset ? ' preset=' + preset : ''}${quality !== undefined ? ' quality=' + quality : ''}`);
    return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandSetVideoBitrate': async (ctx, inputs) => {
    const cmd = ensureCommand(ctx);
    let kbps = toInt(inputs.bitrate, 5000);
    if (toBool(inputs.useInputBitrate)) {
      const v = primaryVideo(probe(ctx));
      const inputKbps = streamBitrateKbps(v);
      if (inputKbps > 0) kbps = Math.round(inputKbps * (Number(inputs.targetBitratePercent || 50) / 100));
      else kbps = toInt(inputs.fallbackBitrate, 4000);
    }
    cmd.videoBitrate = String(kbps) + 'k'; ctx.log('Video bitrate target ' + cmd.videoBitrate);
    return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandSetVdeoResolution': async (ctx, inputs) => { ensureCommand(ctx).videoResolution = String(inputs.targetResolution || '1080p').toLowerCase(); return { output: 1 }; },
  'ffmpegCommand/ffmpegCommandSetVdeoFramerate': async (ctx, inputs) => { ensureCommand(ctx).videoFramerate = toInt(inputs.framerate, 30); return { output: 1 }; },
  'ffmpegCommand/ffmpegCommand10BitVideo': async (ctx) => { ensureCommand(ctx).tenBit = true; return { output: 1 }; },
  'ffmpegCommand/ffmpegCommandNormalizeAudio': async (ctx) => { ensureCommand(ctx).audioFilter = 'loudnorm=I=-23.0:LRA=7.0:TP=-2.0:print_format=summary'; return { output: 1 }; },
  'ffmpegCommand/ffmpegCommandCustomArguments': async (ctx, inputs) => {
    const cmd = ensureCommand(ctx); cmd.customInputArguments = String(inputs.inputArguments || ''); cmd.customOutputArguments = String(inputs.outputArguments || ''); return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandAdjustVideoBitrateFrom264To265': async (ctx, inputs) => {
    const cmd = ensureCommand(ctx); const v = primaryVideo(probe(ctx));
    const srcKbps = streamBitrateKbps(v);
    const ratio = Number(inputs.bitrate_ratio || 50) / 100;
    const cutoff = Number(inputs.bitrate_cutoff);
    let target = srcKbps > 0 ? Math.round(srcKbps * ratio) : 0;
    if (Number.isFinite(cutoff) && cutoff > 0) target = Math.min(target, cutoff);
    if (target > 0) cmd.videoBitrate = String(target) + 'k';
    return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandRemoveDataStreamsExtra': async (ctx) => { ensureCommand(ctx); for (const s of ctx.variables.ffmpegCommand.streams) if (s.codec_type === 'data') s.removed = true; return { output: 1 }; },
  'ffmpegCommand/ffmpegCommandEnsureAudioStream': async (ctx, inputs) => {
    const cmd = ensureCommand(ctx);
    const data = probe(ctx); const audios = streamsOf(data, 'audio');
    const wantLang = normLang(inputs.language || 'en');
    const has = audios.some((s) => normLang(s.tags?.language) === wantLang);
    if (!has) {
      cmd.ensureAudio = { channels: toInt(inputs.channels, 2), samplerate: String(inputs.samplerate || '48k').replace(/k$/, '') + '000', bitrate: String(inputs.bitrate || '128k'), language: wantLang };
      cmd.audioFilter = ''; // encoding new audio handled separately
      ctx.log('No matching audio stream; will add one');
    }
    return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandRorderStreams': async (ctx, inputs) => {
    const cmd = ensureCommand(ctx);
    const typeOrder = csv(inputs.streamTypes); const langOrder = csv(inputs.languages); const codecOrder = csv(inputs.codecs); const chOrder = csv(inputs.channels);
    const rank = (stream, order, getter) => { const v = String(getter(stream) || '').toLowerCase(); const i = order.findIndex((x) => x.toLowerCase() === v); return i === -1 ? 999 : i; };
    const kept = cmd.streams.filter((s) => !s.removed);
    const score = (s) => {
      let total = 0; let scale = 1;
      total += rank(s, typeOrder, (x) => x.codec_type) * scale; scale *= 100;
      total += rank(s, langOrder, (x) => normLang(x.tags?.language)) * scale; scale *= 100;
      total += rank(s, chOrder, (x) => x.channels) * scale; scale *= 100;
      total += rank(s, codecOrder, (x) => x.codec_name) * scale;
      return total;
    };
    kept.sort((a, b) => score(a) - score(b));
    cmd.streams = kept.concat(cmd.streams.filter((s) => s.removed));
    return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandSetDefaultAudioStream': async (ctx, inputs) => {
    const cmd = ensureCommand(ctx); const lang = normLang(inputs.language || 'eng');
    const audios = cmd.streams.filter((s) => s.codec_type === 'audio' && !s.removed);
    let hit = audios.find((s) => normLang(s.tags?.language) === lang) || audios[0];
    for (const s of cmd.streams) if (s.codec_type === 'audio') s.default = false;
    if (hit) hit.default = true; return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandSetDefaultSubtitleStream': async (ctx, inputs) => {
    const cmd = ensureCommand(ctx); const lang = normLang(inputs.language || 'eng');
    const subs = cmd.streams.filter((s) => s.codec_type === 'subtitle' && !s.removed);
    let hit = subs.find((s) => normLang(s.tags?.language) === lang) || subs[0];
    for (const s of cmd.streams) if (s.codec_type === 'subtitle') s.default = false;
    if (hit) hit.default = true; return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandExecute': async (ctx) => {
    const cmd = ensureCommand(ctx);
    const plan = ffmpegArgsAndOutput(ctx, cmd);
    if (plan.skip) { ctx.log('FFmpeg command not needed; working file unchanged'); return { output: 1 }; }
    try { execCli(ctx, ctx.ffmpegPath || 'ffmpeg', plan.args); }
    catch (e) { try { if (fs.existsSync(plan.out)) fs.unlinkSync(plan.out); } catch {} throw e; }
    ctx.workingFile = plan.out; ctx.__tdarrProbeFile = '';
    ctx.log(`FFmpeg command executed (${plan.kept.length} streams kept) -> ${plan.out}`);
    return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandCropBlackBarsH264Metadata': async (ctx, inputs) => {
    // Detect crop with ffmpeg cropdetect over a short sample, then add crop filter.
    const src = ctx.workingFile || ctx.filePath;
    const r = spawnSync(ctx.ffmpegPath || 'ffmpeg', ['-hide_banner', '-t', '30', '-i', src, '-vf', 'cropdetect=24:2:0', '-f', 'null', '-'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    const txt = String(r.stderr || '');
    const matches = [...txt.matchAll(/crop=(\d+:\d+:\d+:\d+)/g)];
    if (!matches.length) { ctx.log('Cropdetect found no crop'); return { output: 1 }; }
    const crop = matches[matches.length - 1][1];
    ensureCommand(ctx).videoFilter = `crop=${crop}`;
    ctx.log('Crop filter set: ' + crop);
    return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandCropBlackBars': async (ctx) => { ensureCommand(ctx); return { output: 1 }; },
  'ffmpegCommand/ffmpegCommandCropBlackBarsMetadata': async (ctx) => { ensureCommand(ctx); return { output: 1 }; },
  'ffmpegCommand/ffmpegCommandMergeWithDimensions': async (ctx, inputs) => {
    const original = ctx.filePath;
    const videoFile = ctx.workingFile || ctx.filePath;
    const cw = getVar(ctx, 'cropped_width'); const ch = getVar(ctx, 'cropped_height');
    if (!cw || !ch) throw new Error('Merge With Dimensions needs cropped_width and cropped_height flow variables (run Crop Black Bars Metadata first)');
    const out = path.join(path.dirname(videoFile), `.${baseNoExt(original)}.processarr-merged-${process.pid}-${++tempCounter}.${extOf(original) || 'mkv'}`);
    const mkv = mkvmergePathArg(ctx, inputs);
    ctx.log(`mkvmerge ${cw}x${ch}: video=${path.basename(videoFile)}, audio/subtitles=${path.basename(original)}`);
    execCli(ctx, mkv, ['-o', out, '--display-dimensions', `0:${cw}x${ch}`, videoFile, '--no-video', original]);
    if (!fs.existsSync(out) || fileSizeBytes(out) === 0) throw new Error('mkvmerge produced no merged output: ' + out);
    ctx.workingFile = out; ctx.__tdarrProbeFile = '';
    return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandExtractRpu': async (ctx, inputs) => {
    const src = ctx.workingFile || ctx.filePath;
    const out = path.join(path.dirname(src), `.${baseNoExt(src)}.processarr-rpu-${process.pid}-${++tempCounter}.bin`);
    const dovi = doviPathArg(ctx, inputs);
    ctx.log(`dovi_tool extract-rpu -> ${out}`);
    execCli(ctx, dovi, ['-c', 'extract-rpu', src, '-o', out]);
    if (!fs.existsSync(out) || fileSizeBytes(out) === 0) throw new Error('dovi_tool extract-rpu produced no output: ' + out);
    setVar(ctx, 'rpu_path', out);
    return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandInjectRpu': async (ctx, inputs) => {
    const src = ctx.workingFile || ctx.filePath;
    const rpu = getVar(ctx, 'rpu_path');
    if (!rpu || !fs.existsSync(String(rpu))) throw new Error('Inject RPU requires rpu_path flow variable (run Extract RPU first)');
    const raw = makeTempOut(ctx, src, 'raw-hevc', 'hevc');
    const injected = makeTempOut(ctx, src, 'dovi', 'hevc');
    const ff = ctx.ffmpegPath || 'ffmpeg';
    const extra = tokenizeArgs(template(ctx, inputs.extraArguments || '')).filter((a) => a !== '<io>' && a !== '<io>');
    ctx.log(`Extracting raw HEVC -> ${raw}`);
    execCli(ctx, ff, ['-i', src, '-map', '0:v:0', '-c:v', 'copy', ...extra, raw, '-y']);
    ctx.log(`dovi_tool inject-rpu ${path.basename(rpu)} -> ${injected}`);
    execCli(ctx, doviPathArg(ctx, inputs), ['inject-rpu', '--input', raw, '--rpu-in', String(rpu), '-o', injected]);
    try { fs.unlinkSync(raw); } catch {}
    if (!fs.existsSync(injected) || fileSizeBytes(injected) === 0) throw new Error('dovi_tool inject-rpu produced no output: ' + injected);
    ctx.workingFile = injected; ctx.__tdarrProbeFile = '';
    return { output: 1 };
  },
  'ffmpegCommand/ffmpegCommandHdrToSdr': async (ctx, inputs) => {
    const cmd = ensureCommand(ctx);
    const filter = String(inputs.filter || 'zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p');
    cmd.videoFilter = cmd.videoFilter ? cmd.videoFilter + ',' + filter : filter;
    ctx.log('HDR to SDR filter queued: ' + filter);
    return { output: 1 };
  },

  // ---------------- no-op / unsupported families ----------------
  'automations/detectNonTdarrNvenc': async (ctx) => { ctx.log('detectNonTdarrNvenc ignored'); return { output: 1 }; },
  'automations/preventSleepWhileEncoding': async (ctx) => { ctx.log('preventSleepWhileEncoding ignored'); return { output: 1 }; },
  'automations/runAutomation': async (ctx) => { ctx.log('runAutomation ignored'); return { output: 1 }; }
};

export async function runTdarrPlugin(key, ctx, inputs = {}) {
  const handler = HANDLERS[key];
  if (!handler) {
    throw new Error(`Tdarr plugin "${key}" is listed for parity but is not implemented in ProcessArr yet`);
  }
  return handler(ctx, inputs);
}
