// Flow templates shipped with ProcessArr.
// The language-strip flow mirrors the Tdarr flow used to remove non-English/non-native audio and subtitles.

const LANG_MAP = `{
  english:'eng', en:'eng', eng:'eng', french:'fre', fr:'fre', fra:'fre', fre:'fre',
  spanish:'spa', es:'spa', spa:'spa', german:'ger', de:'ger', deu:'ger', ger:'ger',
  italian:'ita', it:'ita', ita:'ita', japanese:'jpn', ja:'jpn', jap:'jpn', jpn:'jpn',
  chinese:'chi', zh:'chi', zho:'chi', chi:'chi', korean:'kor', ko:'kor', kor:'kor',
  russian:'rus', ru:'rus', rus:'rus', portuguese:'por', pt:'por', por:'por',
  dutch:'dut', nl:'dut', nld:'dut', dut:'dut', swedish:'swe', sv:'swe', swe:'swe',
  norwegian:'nor', no:'nor', nor:'nor', danish:'dan', da:'dan', dan:'dan',
  finnish:'fin', fi:'fin', fin:'fin', polish:'pol', pl:'pol', pol:'pol',
  czech:'cze', cs:'cze', ces:'cze', cze:'cze', hungarian:'hun', hu:'hun', hun:'hun',
  greek:'gre', el:'gre', ell:'gre', gre:'gre', turkish:'tur', tr:'tur', tur:'tur',
  arabic:'ara', ar:'ara', ara:'ara', hebrew:'heb', he:'heb', heb:'heb',
  hindi:'hin', hi:'hin', hin:'hin', thai:'tha', th:'tha', tha:'tha',
  vietnamese:'vie', vi:'vie', vie:'vie', ukrainian:'ukr', uk:'ukr', ukr:'ukr',
  romanian:'rum', ro:'rum', ron:'rum', rum:'rum', bulgarian:'bul', bg:'bul', bul:'bul',
  croatian:'hrv', hr:'hrv', hrv:'hrv', serbian:'srp', sr:'srp', srp:'srp',
  slovak:'slo', sk:'slo', slk:'slo', slo:'slo', slovenian:'slv', sl:'slv', slv:'slv',
  catalan:'cat', ca:'cat', cat:'cat', basque:'baq', eu:'baq', eus:'baq', baq:'baq',
  galician:'glg', gl:'glg', glg:'glg', indonesian:'ind', id:'ind', ind:'ind',
  malay:'may', ms:'may', msa:'may', may:'may', filipino:'fil', tl:'fil', fil:'fil',
  bengali:'ben', bn:'ben', ben:'ben', tamil:'tam', ta:'tam', tam:'tam',
  telugu:'tel', te:'tel', tel:'tel', marathi:'mar', mr:'mar', mar:'mar',
  urdu:'urd', ur:'urd', urd:'urd', persian:'per', fa:'per', fas:'per', per:'per',
  icelandic:'ice', is:'ice', isl:'ice', ice:'ice', welsh:'wel', cy:'wel', cym:'wel', wel:'wel',
  estonian:'est', et:'est', est:'est', latvian:'lav', lv:'lav', lav:'lav',
  lithuanian:'lit', lt:'lit', lit:'lit', albanian:'alb', sq:'alb', sqi:'alb', alb:'alb',
  macedonian:'mac', mk:'mac', mkd:'mac', mac:'mac', georgian:'geo', ka:'geo', kat:'geo', geo:'geo',
  armenian:'arm', hy:'arm', hye:'arm', arm:'arm', swahili:'swa', sw:'swa', swa:'swa',
  afrikaans:'afr', af:'afr', afr:'afr', latin:'lat', la:'lat', lat:'lat', unknown:'unknown'
}`;

const RESOLVE_LANGUAGE_CODE = `const LANGS = ${LANG_MAP};
function normLang(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[_-]/g, ' ');
  if (!s) return '';
  if (LANGS[s]) return LANGS[s];
  const first = s.split(' ')[0];
  return LANGS[first] || first.slice(0, 3);
}
module.exports = async (args) => {
  const app = args.appConfig || {};
  const host = String(app.baseUrl || app.base_url || '').replace(/\\/+$/, '');
  const key = String(app.apiKey || app.api_key || '');
  const filePath = String(args.originalLibraryFile?._id || args.inputFileObj?._id || '');
  if (!host || !key || !filePath) {
    args.jobLog('Resolve Original Language: Arr app is not configured for this library');
    return { outputFileObj: args.inputFileObj, outputNumber: 2, variables: args.variables };
  }
  const mediaType = String(args.librarySettings?.media_type || app.type || '').toLowerCase();
  const isMovie = mediaType.includes('movie') || mediaType.includes('radarr');
  const rawBase = filePath.split('/').pop().replace(/\\.[^.]+$/, '');
  const simple = rawBase.replace(/[._]+/g, ' ').replace(/\\b(2160p|1080p|720p|480p|4k|web|webrip|webdl|bluray|brrip|remux|x264|x265|hevc|h264|h265|aac|ac3|dts|atmos|dolby|vision|hdr|hdr10|proper|repack|amzn|nf|dsnp|hmax)\\b.*$/i, '').trim();
  const candidates = [rawBase];
  if (simple && simple !== rawBase) candidates.push(simple);
  let found = null;
  for (const title of candidates) {
    const q = 'path=' + encodeURIComponent(filePath) + '&title=' + encodeURIComponent(title);
    const res = await fetch(host + '/api/v3/parse?' + q, { headers: { 'X-Api-Key': key } });
    if (!res.ok) { args.jobLog('Resolve Original Language: Arr parse HTTP ' + res.status); continue; }
    const j = await res.json();
    const obj = isMovie ? j.movie : j.series;
    if (obj) { found = { j, obj }; break; }
  }
  if (!found) {
    args.jobLog('Resolve Original Language: Arr does not know ' + filePath);
    return { outputFileObj: args.inputFileObj, outputNumber: 2, variables: args.variables };
  }
  const { j, obj } = found;
  const langName = String(obj.originalLanguage?.name || '').trim();
  const langCode = normLang(langName);
  if (!langCode || langCode === 'unknown') {
    args.jobLog('Resolve Original Language: Arr item has no original language');
    return { outputFileObj: args.inputFileObj, outputNumber: 2, variables: args.variables };
  }
  args.variables.user = args.variables.user || {};
  args.variables.user.origLang = langCode;
  args.variables.user.origLangName = langName;
  args.variables.user.arrId = obj.id;
  let matchedTitle = '';
  if (isMovie) {
    matchedTitle = String(obj.title || '').trim() + (obj.year ? ' (' + obj.year + ')' : '');
  } else {
    const info = j.parsedEpisodeInfo || {};
    const eps = Array.isArray(j.episodes) ? j.episodes : [];
    const season = info.seasonNumber ?? eps[0]?.seasonNumber ?? obj.seasonNumber ?? 1;
    let epNums = Array.isArray(info.episodeNumbers) && info.episodeNumbers.length
      ? info.episodeNumbers
      : eps.map((e) => e.episodeNumber).filter((n) => Number.isFinite(n));
    if (!epNums.length) epNums = [info.episodeNumber ?? obj.episodeNumber ?? 1];
    const pad = (n) => String(n).padStart(2, '0');
    const epTag = 'S' + pad(season) + epNums.map((n) => 'E' + pad(n)).join('');
    const epTitle = String(eps[0]?.title || info.episodeTitle || '').trim();
    matchedTitle = String(obj.title || info.seriesTitle || '').trim() + ' - ' + epTag + (epTitle ? ' - ' + epTitle : '');
  }
  args.variables.user.matchedTitle = matchedTitle;
  args.variables.user.arrTitle = String(obj.title || '');
  args.variables.user.arrYear = obj.year ?? '';
  args.jobLog('Resolved original language ' + langName + ' (' + langCode + ') for ' + matchedTitle);
  return { outputFileObj: args.inputFileObj, outputNumber: 1, variables: args.variables };
};`;

const REMOVE_NON_ENGLISH_AUDIO_CODE = `const LANGS = ${LANG_MAP};
function normLang(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[_-]/g, ' ');
  if (!s) return '';
  if (LANGS[s]) return LANGS[s];
  const first = s.split(' ')[0];
  return LANGS[first] || first.slice(0, 3);
}
module.exports = async (args) => {
  const streams = args.variables?.ffmpegCommand?.streams || [];
  let removed = 0; let kept = 0;
  for (const s of streams) {
    if (String(s.codec_type || '').toLowerCase() !== 'audio') continue;
    const lang = normLang(s.tags?.language || s.tags?.LANGUAGE || '');
    if (!lang) { kept += 1; continue; } // Untagged audio is kept so a single default track is never lost.
    if (lang !== 'eng') { s.removed = true; removed += 1; } else kept += 1;
  }
  args.jobLog('Non-English audio filter: removed ' + removed + ', kept ' + kept);
  return { outputFileObj: args.inputFileObj, outputNumber: 1, variables: args.variables };
};`;

const REMOVE_UNWANTED_SUBTITLES_CODE = `const LANGS = ${LANG_MAP};
function normLang(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/[_-]/g, ' ');
  if (!s) return '';
  if (LANGS[s]) return LANGS[s];
  const first = s.split(' ')[0];
  return LANGS[first] || first.slice(0, 3);
}
module.exports = async (args) => {
  const origLang = normLang(args.variables?.user?.origLang || 'eng');
  const allowed = { eng: true };
  if (origLang) allowed[origLang] = true;
  const streams = args.variables?.ffmpegCommand?.streams || [];
  let removed = 0; let kept = 0;
  for (const s of streams) {
    if (String(s.codec_type || '').toLowerCase() !== 'subtitle') continue;
    const title = String(s.tags?.title || s.tags?.TITLE || '').toLowerCase();
    const isCommentary = /commentary|comment\\b/.test(title);
    if (isCommentary) { s.removed = true; removed += 1; continue; }
    const lang = normLang(s.tags?.language || s.tags?.LANGUAGE || '');
    if (!lang) { kept += 1; continue; } // Untagged subtitles are kept rather than guessing.
    if (!allowed[lang]) { s.removed = true; removed += 1; } else kept += 1;
  }
  args.jobLog('Subtitle filter: removed ' + removed + ', kept ' + kept + ' (allowed languages: ' + Object.keys(allowed).join(', ') + ')');
  return { outputFileObj: args.inputFileObj, outputNumber: 1, variables: args.variables };
};`;

export function languageStripFlowDefinition() {
  const step = (id, pluginId, inputs = {}) => ({ id, pluginId, inputs, note: '' });
  const steps = [
    step('step-input', 'builtin-tdarr-input-file', { fileAccessChecks: false, pauseNodeIfAccessChecksFail: false }),
    step('step-skip', 'builtin-tdarr-processed-check', { checkType: 'filePath' }),
    step('step-resolve', 'builtin-tdarr-custom-function', { code: RESOLVE_LANGUAGE_CODE }),
    step('step-check-lang', 'builtin-tdarr-check-flow-variable', { variable: 'origLang', condition: '==', value: 'eng' }),
    step('step-cmd-start-en', 'builtin-tdarr-ffmpeg-command-start', {}),
    step('step-remove-audio', 'builtin-tdarr-custom-function', { code: REMOVE_NON_ENGLISH_AUDIO_CODE }),
    step('step-remove-subs-en', 'builtin-tdarr-custom-function', { code: REMOVE_UNWANTED_SUBTITLES_CODE }),
    step('step-cmd-start-other', 'builtin-tdarr-ffmpeg-command-start', {}),
    step('step-remove-subs-other', 'builtin-tdarr-custom-function', { code: REMOVE_UNWANTED_SUBTITLES_CODE }),
    step('step-execute', 'builtin-tdarr-ffmpeg-command-execute', {}),
    step('step-replace', 'builtin-tdarr-replace-original-file', {}),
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
  edge('step-skip', 1, 'step-resolve');
  edge('step-skip', 2, 'step-end');
  edge('step-resolve', 1, 'step-check-lang');
  edge('step-resolve', 2, 'step-fail');
  edge('step-check-lang', 1, 'step-cmd-start-en');
  edge('step-check-lang', 2, 'step-cmd-start-other');
  edge('step-cmd-start-en', 1, 'step-remove-audio');
  edge('step-remove-audio', 1, 'step-remove-subs-en');
  edge('step-remove-subs-en', 1, 'step-execute');
  edge('step-cmd-start-other', 1, 'step-remove-subs-other');
  edge('step-remove-subs-other', 1, 'step-execute');
  edge('step-execute', 1, 'step-replace');
  edge('step-replace', 1, 'step-copy');
  edge('step-replace', 2, 'step-copy');
  edge('step-copy', 1, 'step-rename');
  edge('step-rename', 1, 'step-set-working');
  edge('step-set-working', 1, 'step-notify');
  edge('step-notify', 1, 'step-end');
  edge('step-notify', 2, 'step-end');
  edge('step-fail', 1, 'step-end');
  const layout = {
    'step-input': { x: 40, y: 80 },
    'step-skip': { x: 280, y: 80 },
    'step-resolve': { x: 520, y: 80 },
    'step-check-lang': { x: 760, y: 80 },
    'step-cmd-start-en': { x: 1010, y: 20 },
    'step-remove-audio': { x: 1250, y: 20 },
    'step-remove-subs-en': { x: 1490, y: 20 },
    'step-cmd-start-other': { x: 1010, y: 220 },
    'step-remove-subs-other': { x: 1250, y: 220 },
    'step-execute': { x: 1760, y: 120 },
    'step-replace': { x: 2000, y: 120 },
    'step-copy': { x: 2240, y: 120 },
    'step-rename': { x: 2480, y: 120 },
    'step-set-working': { x: 2720, y: 120 },
    'step-notify': { x: 2960, y: 120 },
    'step-end': { x: 3200, y: 120 },
    'step-fail': { x: 1010, y: 380 }
  };
  return {
    name: 'Strip non-native and non-English audio/subtitles (Tdarr flow)',
    description: 'Tdarr Flow equivalent: resolve the Arr original language. Native English titles lose non-English audio and subtitles; non-English titles keep their audio and lose subtitles that are neither English nor the native language. Commentary subtitles are removed.',
    steps,
    layout,
    connections
  };
}
