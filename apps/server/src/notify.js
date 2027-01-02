// Uvi notification hooks for ProcessArr job lifecycle events.
//
// Fire-and-forget HTTP POSTs to the Uvi avatar API (`POST /v1/message`). Each event
// becomes one conversational turn in the target Uvi instance, which announces it via
// TTS and routes follow-up work (see the Uvi AGENTS.md "ProcessArr events" section).
// Nothing here may ever throw into the job lifecycle: all network errors are logged.

import path from 'node:path';

const MILESTONES = [25, 50, 75];
const NOTIFY_TIMEOUT_MS = 45_000;
// jobId -> highest progress milestone already announced (progress events only).
const lastMilestones = new Map();

export function uviSettings(store) {
  return {
    enabled: store.getSetting('uviNotifyEnabled') === 'true' || store.getSetting('uviNotifyEnabled') === true,
    url: String(store.getSetting('uviNotifyUrl') || ''),
    token: String(store.getSetting('uviNotifyToken') || ''),
    workUrl: String(store.getSetting('uviNotifyWorkUrl') || ''),
    workToken: String(store.getSetting('uviNotifyWorkToken') || ''),
    progress: store.getSetting('uviNotifyProgress') === 'true' || store.getSetting('uviNotifyProgress') === true
  };
}

function jobVariables(job) {
  const raw = job?.variables;
  if (!raw) return {};
  if (typeof raw === 'object') return raw;
  try { return JSON.parse(raw) || {}; } catch { return {}; }
}

function basename(p) {
  try { return path.basename(String(p || '')); } catch { return String(p || ''); }
}

// Resolved Arr identity when the flow has it (variables), else the file name.
export function jobTitle(job) {
  const v = jobVariables(job);
  const title = v.matchedTitle || v.arrTitle || v.lidarrTitle || v.title || v.artistName || '';
  return String(title || '').trim() || basename(job?.file_path);
}

function libraryName(store, job) {
  try {
    const lib = job?.library_id ? store.getLibrary?.(job.library_id) : null;
    return lib?.name || '';
  } catch { return ''; }
}

function postJson(url, token, body, what) {
  const target = String(url || '').replace(/\/+$/, '') + '/v1/message';
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  fetch(target, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS)
  }).then((r) => {
    if (!r.ok) r.text().then((t) => console.error(`uvi notify (${what}): HTTP ${r.status} ${String(t).slice(0, 200)}`)).catch(() => {});
  }).catch((e) => {
    console.error(`uvi notify (${what}) failed:`, e?.cause?.message || e?.message || e);
  });
}

export function fireUviEvent(store, event, job, extra = {}) {
  const s = uviSettings(store);
  if (!s.enabled || !s.url) return;
  const title = jobTitle(job);
  const lib = libraryName(store, job);
  const where = lib ? ` (library: ${lib})` : '';
  let message;
  if (event === 'start') {
    message = `[ProcessArr] Job ${job.id} STARTED — "${title}"${where}, file: ${job.file_path}. Announce the start of processing briefly; use the movie title, or show name and season/episode, when known.`;
  } else if (event === 'complete') {
    const mins = job.duration_ms ? Math.max(1, Math.round(job.duration_ms / 60000)) : 0;
    const savedGb = job.bytes_saved ? (job.bytes_saved / 1e9).toFixed(1) : '0';
    message = `[ProcessArr] Job ${job.id} COMPLETED — "${title}"${where}. Finished at ${job.final_path || 'import path'}${mins ? `, took ~${mins} min` : ''}${job.bytes_saved ? `, saved ~${savedGb} GB` : ''}. Announce completion briefly.`;
  } else if (event === 'fail') {
    message = `[ProcessArr] Job ${job.id} FAILED — "${title}"${where}. Error: ${job.error || 'unknown'}. Report the failure briefly, then diagnose and try to correct it (check the job via the ProcessArr API; requeue if the error looks transient; otherwise explain what needs review).`;
  } else {
    message = `[ProcessArr] ${String(event).toUpperCase()} — "${title}"${where} (job ${job.id}).`;
  }
  postJson(s.url, s.token, { message, voice: true }, event);
}

// Progress announcements go to the Uvi work instance (monitor), throttled to milestones.
export function maybeFireProgress(store, job) {
  const s = uviSettings(store);
  if (!s.enabled || !s.progress || !s.workUrl) return;
  const pct = Number(job.progress) || 0;
  const fired = lastMilestones.get(job.id) || 0;
  const next = MILESTONES.find((m) => m > fired && pct >= m);
  if (!next) return;
  lastMilestones.set(job.id, next);
  const title = jobTitle(job);
  postJson(
    s.workUrl,
    s.workToken || s.token,
    { message: `[ProcessArr] Progress ${next}% — "${title}" (job ${job.id}). You are tracking this job; announce the progress briefly (e.g. "${title} is ${next} percent processed").`, voice: true },
    `progress-${next}`
  );
}

export function clearProgressTracking(jobId) {
  lastMilestones.delete(String(jobId || ''));
}