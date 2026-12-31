// Lidarr quality-profile helpers shared by the music flow runtime.

const LOSSLESS_FORMATS = new Set(['flac', 'alac', 'ape', 'wavpack', 'wav', 'aiff', 'dsd']);

export function normalizeAudioFormat(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw) return '';
  if (raw === 'vorbis' || raw === 'libvorbis' || raw === 'ogg') return 'ogg';
  if (raw === 'mpeg' || raw === 'libmp3lame' || raw === 'mp3') return 'mp3';
  if (raw === 'mp4a' || raw === 'aac') return 'aac';
  if (raw === 'libopus' || raw === 'opus') return 'opus';
  if (raw === 'flac') return 'flac';
  if (raw === 'alac') return 'alac';
  if (raw === 'wavpack' || raw === 'wv') return 'wavpack';
  if (raw === 'ape' || raw === 'monkey' || raw === 'monkeys audio') return 'ape';
  if (raw === 'pcm_s16le' || raw === 'pcm_s24le' || raw === 'pcm_s32le' || raw === 'pcm_f32le' || raw === 'pcm_u8' || raw.startsWith('pcm_') || raw === 'wav') return 'wav';
  return raw;
}

export function isLosslessAudioFormat(value) {
  return LOSSLESS_FORMATS.has(normalizeAudioFormat(value));
}

export function lidarrTargetFromProfile(profile) {
  if (!profile) return null;
  if (String(profile.cutoff ?? '0') === '0') return null;
  const cutoff = String(profile.cutoff);
  const items = profile.items || [];
  let selected = null;
  for (const item of items) {
    if (String(item?.id ?? '') === cutoff || String(item?.quality?.id ?? '') === cutoff) selected = item;
  }
  const qualities = [];
  if (selected?.quality?.name) qualities.push({ id: selected.quality.id, name: selected.quality.name });
  for (const q of selected?.items || selected?.qualities || []) {
    if (q?.quality?.name) qualities.push({ id: q.quality.id, name: q.quality.name });
  }
  if (!qualities.length) {
    for (const item of items) {
      if (item?.quality?.name) qualities.push({ id: item.quality.id, name: item.quality.name });
      for (const q of item?.items || item?.qualities || []) if (q?.quality?.name) qualities.push({ id: q.quality.id, name: q.quality.name });
    }
  }
  const names = qualities.map((q) => q.name);
  const lossless = names.find((n) => /^(flac|alac|ape|wavpack|flac 24bit|alac 24bit)$/i.test(n));
  if (lossless) return { format: lossless.toLowerCase().includes('flac') ? 'flac' : normalizeAudioFormat(lossless), codec: normalizeAudioFormat(lossless), bitrateKbps: null, quality: lossless };
  const mp3 = names.filter((n) => /^mp3/i.test(n));
  if (mp3.length) {
    let best = null; let bestRate = -1;
    for (const n of mp3) {
      const m = n.match(/MP3-(\d+)/i);
      const rate = m ? Number(m[1]) : 0;
      if (rate > bestRate) { bestRate = rate; best = n; }
    }
    if (best) return { format: 'mp3', codec: 'mp3', bitrateKbps: bestRate || null, quality: best };
  }
  const aac = names.filter((n) => /^aac/i.test(n)).sort().pop();
  if (aac) {
    const m = aac.match(/(\d+)/);
    return { format: 'aac', codec: 'aac', bitrateKbps: m ? Number(m[1]) : null, quality: aac };
  }
  const ogg = names.filter((n) => /^(ogg|vorbis)/i.test(n)).sort().pop();
  if (ogg) return { format: 'ogg', codec: 'vorbis', bitrateKbps: null, quality: ogg };
  const anyName = names.find((n) => n && !/unknown/i.test(n));
  if (!anyName) return null;
  const format = normalizeAudioFormat(anyName.toLowerCase().split(/[ -]/)[0]);
  return { format, codec: format, bitrateKbps: null, quality: anyName };
}

export function decideMusicProfileFit(current, target) {
  if (!current || !current.format) return { action: 'unresolved', reason: 'no audio stream found' };
  if (!target) return { action: 'pass', reason: 'quality profile accepts any audio format (no cutoff target)' };
  const cf = normalizeAudioFormat(current.format);
  const tf = normalizeAudioFormat(target.format);
  if (!tf) return { action: 'unresolved', reason: 'quality profile has no resolvable target format' };
  if (isLosslessAudioFormat(tf)) {
    return { action: 'pass', reason: 'profile target ' + (target.quality || tf) + ' is lossless and therefore matches or exceeds the file audio (' + (current.quality || cf) + ')' };
  }
  if (isLosslessAudioFormat(cf)) {
    return { action: 'downsample', reason: 'file audio ' + (current.quality || cf) + ' is lossless but profile target ' + (target.quality || tf) + ' is lossy' };
  }
  const cRate = Number(current.bitrateKbps) || 0;
  const tRate = Number(target.bitrateKbps) || 0;
  if (tRate > 0 && cRate <= 0) {
    return { action: 'unresolved', reason: 'could not determine bitrate for current ' + (current.quality || cf) + ' audio and profile target is ' + (target.quality || tf) };
  }
  if (tRate > 0) {
    if (cRate > tRate) {
      return { action: 'downsample', reason: 'current ' + (current.quality || cf) + ' at ' + cRate + ' kbps exceeds profile target ' + (target.quality || tf) + ' at ' + tRate + ' kbps' };
    }
    return { action: 'pass', reason: 'current ' + (current.quality || cf) + ' at ' + cRate + ' kbps fits within profile target ' + (target.quality || tf) + ' at ' + tRate + ' kbps' };
  }
  if (cf === tf) return { action: 'pass', reason: 'current ' + (current.quality || cf) + ' matches profile target ' + (target.quality || tf) };
  return { action: 'pass', reason: 'profile target ' + (target.quality || tf) + ' has no numeric bitrate bound; current ' + (current.quality || cf) + ' passes' };
}

export function audioEncoderSpec(format) {
  const f = normalizeAudioFormat(format);
  switch (f) {
    case 'mp3': return { encoder: 'libmp3lame', container: 'mp3', codec: 'mp3' };
    case 'aac': return { encoder: 'aac', container: 'm4a', codec: 'aac' };
    case 'opus': return { encoder: 'libopus', container: 'opus', codec: 'opus' };
    case 'ogg': return { encoder: 'libvorbis', container: 'ogg', codec: 'vorbis' };
    case 'flac': return { encoder: 'flac', container: 'flac', codec: 'flac' };
    case 'alac': return { encoder: 'alac', container: 'm4a', codec: 'alac' };
    case 'wav': return { encoder: 'pcm_s16le', container: 'wav', codec: 'pcm_s16le' };
    case 'wavpack': return { encoder: 'wavpack', container: 'wv', codec: 'wavpack' };
    default: return null;
  }
}

export function audioEncoderArgs(spec, bitrateKbps, qualityName = '') {
  if (!spec) return [];
  const args = ['-c:a', spec.encoder];
  const rate = Number(bitrateKbps) || 0;
  if (['libmp3lame', 'aac', 'libopus', 'libvorbis'].includes(spec.encoder)) {
    if (rate > 0) args.push('-b:a', String(Math.round(rate)) + 'k');
    else if (spec.encoder === 'libvorbis') {
      const m = String(qualityName || '').match(/Q(\d+)/i);
      args.push('-q:a', String(m ? Number(m[1]) : 5));
    } else if (spec.encoder === 'libmp3lame') args.push('-q:a', '2');
    else if (spec.encoder === 'libopus') args.push('-b:a', '128k');
  }
  return args;
}
