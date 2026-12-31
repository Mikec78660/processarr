// Flow templates shipped with ProcessArr.
// The language-strip flow mirrors the Tdarr flow used to remove non-English/non-native audio and subtitles.
// It uses reusable built-in ProcessArr plugins only — no inline Custom JS Function code steps.

export function languageStripFlowDefinition() {
  const step = (id, pluginId, inputs = {}) => ({ id, pluginId, inputs, note: '' });
  const subtitleKeep = {
    codecType: 'subtitle',
    allowedLanguages: 'eng',
    includeNative: true,
    removeCommentary: true,
    keepUntagged: true
  };
  const steps = [
    step('step-input', 'builtin-tdarr-input-file', { fileAccessChecks: false, pauseNodeIfAccessChecksFail: false }),
    step('step-skip', 'builtin-tdarr-processed-check', { checkType: 'filePath' }),
    step('step-health-in', 'builtin-tdarr-run-health-check', { type: 'quick', gpuAcceleration: 'auto' }),
    step('step-resolve', 'builtin-pa-arr-media-identity', {}),
    step('step-check-lang', 'builtin-tdarr-check-flow-variable', { variable: 'origLang', condition: '==', value: 'eng' }),
    step('step-cmd-start-en', 'builtin-tdarr-ffmpeg-command-start', {}),
    step('step-remove-audio', 'builtin-pa-keep-streams-by-language', {
      codecType: 'audio',
      allowedLanguages: 'eng',
      includeNative: false,
      removeCommentary: false,
      keepUntagged: true
    }),
    step('step-remove-subs-en', 'builtin-pa-keep-streams-by-language', subtitleKeep),
    step('step-cmd-start-other', 'builtin-tdarr-ffmpeg-command-start', {}),
    step('step-remove-subs-other', 'builtin-pa-keep-streams-by-language', subtitleKeep),
    step('step-check-codec', 'builtin-tdarr-check-video-codec', { codec: 'h264' }),
    step('step-check-res', 'builtin-tdarr-check-video-resolution', {}),
    step('step-bitrate-1080', 'builtin-tdarr-check-overall-bitrate', { unit: 'kbps', greaterThan: 5000, lessThan: 1000000 }),
    step('step-bitrate-4k', 'builtin-tdarr-check-overall-bitrate', { unit: 'kbps', greaterThan: 10000, lessThan: 1000000 }),
    step('step-set-encoder', 'builtin-tdarr-ffmpeg-command-set-video-encoder', {
      outputCodec: 'hevc',
      ffmpegPresetEnabled: true,
      ffmpegPreset: 'fast',
      ffmpegQualityEnabled: true,
      ffmpegQuality: 25,
      hardwareEncoding: true,
      hardwareType: 'auto',
      hardwareDecoding: true,
      forceEncoding: true
    }),
    step('step-execute', 'builtin-tdarr-ffmpeg-command-execute', {}),
    step('step-replace', 'builtin-tdarr-replace-original-file', {}),
    step('step-health-work', 'builtin-tdarr-run-health-check', { type: 'full', gpuAcceleration: 'auto' }),
    step('step-copy', 'builtin-tdarr-copy-to-directory', { outputDirectory: '{{library.importPath}}', keepRelativePath: false, makeWorkingFile: true }),
    step('step-rename', 'builtin-tdarr-rename-file', { fileRename: '{{{args.variables.user.matchedTitle}}}.${container}' }),
    step('step-set-working', 'builtin-tdarr-set-working-file', { source: 'originalFile', customPath: '' }),
    step('step-notify', 'builtin-tdarr-notify-radarr-or-sonarr', { arr: '', arr_api_key: '', arr_host: '', autoRename: false }),
    step('step-fail', 'builtin-tdarr-fail-flow', {}),
    step('step-end', 'builtin-end', {})
  ];
  const connections = [];
  let n = 0;
  const edge = (fromStep, output, toStep) => connections.push({ id: `conn-lang-${++n}`, from: { stepId: fromStep, output }, to: { stepId: toStep } });
  edge('step-input', 1, 'step-skip');
  edge('step-skip', 1, 'step-health-in');
  edge('step-skip', 2, 'step-end');
  edge('step-health-in', 1, 'step-resolve');
  edge('step-resolve', 1, 'step-check-lang');
  edge('step-resolve', 2, 'step-fail');
  edge('step-check-lang', 1, 'step-cmd-start-en');
  edge('step-check-lang', 2, 'step-cmd-start-other');
  edge('step-cmd-start-en', 1, 'step-remove-audio');
  edge('step-remove-audio', 1, 'step-remove-subs-en');
  edge('step-remove-subs-en', 1, 'step-check-codec');
  edge('step-cmd-start-other', 1, 'step-remove-subs-other');
  edge('step-remove-subs-other', 1, 'step-check-codec');
  edge('step-check-codec', 1, 'step-check-res');
  edge('step-check-codec', 2, 'step-execute');
  edge('step-check-res', 4, 'step-bitrate-1080');
  edge('step-check-res', 6, 'step-bitrate-4k');
  for (const out of [1, 2, 3, 5, 7, 8, 9]) edge('step-check-res', out, 'step-execute');
  edge('step-bitrate-1080', 1, 'step-set-encoder');
  edge('step-bitrate-1080', 2, 'step-execute');
  edge('step-bitrate-4k', 1, 'step-set-encoder');
  edge('step-bitrate-4k', 2, 'step-execute');
  edge('step-set-encoder', 1, 'step-execute');
  edge('step-execute', 1, 'step-replace');
  edge('step-replace', 1, 'step-health-work');
  edge('step-replace', 2, 'step-health-work');
  edge('step-health-work', 1, 'step-copy');
  edge('step-copy', 1, 'step-rename');
  edge('step-rename', 1, 'step-set-working');
  edge('step-set-working', 1, 'step-notify');
  edge('step-notify', 1, 'step-end');
  edge('step-notify', 2, 'step-end');
  edge('step-fail', 1, 'step-end');
  const layout = {
    'step-input': { x: 40, y: 80 },
    'step-skip': { x: 280, y: 80 },
    'step-health-in': { x: 520, y: 80 },
    'step-resolve': { x: 760, y: 80 },
    'step-check-lang': { x: 1000, y: 80 },
    'step-cmd-start-en': { x: 1250, y: 20 },
    'step-remove-audio': { x: 1490, y: 20 },
    'step-remove-subs-en': { x: 1730, y: 20 },
    'step-cmd-start-other': { x: 1250, y: 220 },
    'step-remove-subs-other': { x: 1490, y: 220 },
    'step-check-codec': { x: 1970, y: 120 },
    'step-check-res': { x: 2210, y: 120 },
    'step-bitrate-1080': { x: 2450, y: 20 },
    'step-bitrate-4k': { x: 2450, y: 220 },
    'step-set-encoder': { x: 2690, y: 120 },
    'step-execute': { x: 2930, y: 120 },
    'step-replace': { x: 3170, y: 120 },
    'step-health-work': { x: 3410, y: 120 },
    'step-copy': { x: 3650, y: 120 },
    'step-rename': { x: 3890, y: 120 },
    'step-set-working': { x: 4130, y: 120 },
    'step-notify': { x: 4370, y: 120 },
    'step-end': { x: 4610, y: 120 },
    'step-fail': { x: 1250, y: 420 }
  };
  return {
    name: 'Strip non-native and non-English audio/subtitles (Tdarr flow)',
    description: 'Tdarr Flow equivalent built from standard reusable plugins: run an incoming quick health check, resolve the Arr original language, strip non-English/non-native audio and subtitles, convert H.264 video to HEVC when the overall bitrate exceeds 5 Mbps at 1080p or 10 Mbps at 4KUHD, then run a full health check on the working file before copying it to the output folder. Native English titles lose non-English audio and subtitles; non-English titles keep their audio and lose subtitles that are neither English nor the native language. Commentary subtitles are removed.',
    steps,
    layout,
    connections
  };
}

export function tvFlowDefinition() {
  const def = languageStripFlowDefinition();
  def.name = 'TV — Language strip + HEVC bitrate conversion';
  def.description = 'TV library flow (same behavior as Movies for now). Quick incoming health check; resolve the Sonarr original language; strip non-English/non-native audio and subtitles; convert H.264 to HEVC when the overall bitrate exceeds 5 Mbps at 1080p or 10 Mbps at 4KUHD; full health check; copy to the TV import folder and refresh Sonarr. Native English titles lose non-English audio and subtitles; non-English titles keep their audio and lose subtitles that are neither English nor the native language. Commentary subtitles are removed.';
  return def;
}

export function moviesFlowDefinition() {
  const def = languageStripFlowDefinition();
  def.name = 'Movies — Language strip + HEVC bitrate conversion';
  def.description = 'Movies library flow (same behavior as TV for now). Quick incoming health check; resolve the Radarr original language; strip non-English/non-native audio and subtitles; convert H.264 to HEVC when the overall bitrate exceeds 5 Mbps at 1080p or 10 Mbps at 4KUHD; full health check; copy to the Movies import folder and refresh Radarr. Native English titles lose non-English audio and subtitles; non-English titles keep their audio and lose subtitles that are neither English nor the native language. Commentary subtitles are removed.';
  return def;
}

export function musicQualityFlowDefinition() {
  const step = (id, pluginId, inputs = {}) => ({ id, pluginId, inputs, note: '' });
  const steps = [
    step('step-input', 'builtin-tdarr-input-file', { fileAccessChecks: false, pauseNodeIfAccessChecksFail: false }),
    step('step-skip', 'builtin-tdarr-processed-check', { checkType: 'filePath' }),
    step('step-profile', 'builtin-pa-lidarr-quality-profile', {}),
    step('step-convert', 'builtin-pa-convert-audio-profile', {}),
    step('step-health-converted', 'builtin-tdarr-run-health-check', { type: 'full', gpuAcceleration: 'auto' }),
    step('step-move-converted', 'builtin-tdarr-move-to-directory', { outputDirectory: '{{library.importPath}}', keepRelativePath: false }),
    step('step-health-pass', 'builtin-tdarr-run-health-check', { type: 'full', gpuAcceleration: 'auto' }),
    step('step-copy-pass', 'builtin-tdarr-copy-to-directory', { outputDirectory: '{{library.importPath}}', keepRelativePath: false, makeWorkingFile: true }),
    step('step-rename', 'builtin-tdarr-rename-file', { fileRename: '{{{args.variables.user.musicImportName}}}' }),
    step('step-set-working', 'builtin-tdarr-set-working-file', { source: 'originalFile', customPath: '' }),
    step('step-notify', 'builtin-pa-notify-lidarr', {}),
    step('step-fail', 'builtin-tdarr-fail-flow', {}),
    step('step-end', 'builtin-end', {})
  ];
  const connections = [];
  let n = 0;
  const edge = (fromStep, output, toStep) => connections.push({ id: `conn-music-${++n}`, from: { stepId: fromStep, output }, to: { stepId: toStep } });
  edge('step-input', 1, 'step-skip');
  edge('step-skip', 1, 'step-profile');
  edge('step-skip', 2, 'step-end');
  edge('step-profile', 1, 'step-convert');
  edge('step-profile', 2, 'step-health-pass');
  edge('step-profile', 3, 'step-fail');
  edge('step-convert', 1, 'step-health-converted');
  edge('step-health-converted', 1, 'step-move-converted');
  edge('step-move-converted', 1, 'step-rename');
  edge('step-health-pass', 1, 'step-copy-pass');
  edge('step-copy-pass', 1, 'step-rename');
  edge('step-rename', 1, 'step-set-working');
  edge('step-set-working', 1, 'step-notify');
  edge('step-notify', 1, 'step-end');
  edge('step-notify', 2, 'step-end');
  edge('step-fail', 1, 'step-end');
  const layout = {
    'step-input': { x: 40, y: 140 },
    'step-skip': { x: 280, y: 140 },
    'step-profile': { x: 520, y: 140 },
    'step-convert': { x: 760, y: 60 },
    'step-health-converted': { x: 1000, y: 60 },
    'step-move-converted': { x: 1240, y: 60 },
    'step-health-pass': { x: 760, y: 240 },
    'step-copy-pass': { x: 1000, y: 240 },
    'step-rename': { x: 1480, y: 150 },
    'step-set-working': { x: 1720, y: 150 },
    'step-notify': { x: 1960, y: 150 },
    'step-end': { x: 2200, y: 150 },
    'step-fail': { x: 520, y: 420 }
  };
  return {
    name: 'Music — Fit audio to Lidarr artist quality profile',
    description: 'Music library flow. Looks up the file artist in Lidarr (/api/v1/parse), reads the quality profile assigned to that artist, resolves the profile cutoff target, and compares the file audio stream against it. If the file is higher quality than the target (for example a lossless FLAC file when the artist profile targets 320 kbps MP3), the audio is transcoded down to the profile format and bitrate. If the profile target matches or is higher quality than the file, the original audio passes through untouched. Artist/profile/audio lookups that cannot be resolved fail to the error list. Finished files are placed in the import folder under the original base name (with the target container extension when downsampled) and Lidarr is asked to refresh the artist.',
    steps,
    layout,
    connections
  };
}
