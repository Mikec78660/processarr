import fs from 'node:fs';
import path from 'node:path';
import { reconcileProfileFeedback } from './reconciler.js';

const VIDEO_EXT = new Set(['.mkv', '.mp4', '.avi', '.mov', '.m4v', '.ts', '.m2ts', '.webm', '.wmv', '.flv', '.mpg', '.mpeg', '.vob']);
const AUDIO_EXT = new Set(['.flac', '.mp3', '.m4a', '.aac', '.ogg', '.opus', '.wav', '.wma', '.ape', '.wv', '.alac']);

export function isMediaFileForType(fileName, mediaType) {
  if (fileName.startsWith('.')) return false;
  const ext = path.extname(fileName).toLowerCase();
  if (mediaType === 'music') return AUDIO_EXT.has(ext);
  return VIDEO_EXT.has(ext);
}

export function walkMediaFiles(root, mediaType, maxFiles = 20000) {
  const out = [];
  if (!root || !fs.existsSync(root)) return out;
  const stack = [root];
  while (stack.length && out.length < maxFiles) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { stack.push(full); continue; }
      if (!entry.isFile()) continue;
      if (!isMediaFileForType(entry.name, mediaType)) continue;
      let st;
      try { st = fs.statSync(full); } catch (e) { continue; }
      out.push({ path: full, size: st.size, mtimeMs: Math.round(st.mtimeMs) });
      if (out.length >= maxFiles) break;
    }
  }
  return out;
}

/**
 * Watch library source folders and queue processing jobs for new/changed files.
 */
export async function scanLibraries(store, log = () => {}) {
  const summary = { libraries: 0, files: 0, queued: 0, alreadyProcessed: 0, alreadyQueued: 0, missingDir: 0 };
  for (const lib of store.listLibraries()) {
    if (!lib.enabled) continue;
    summary.libraries += 1;
    if (!fs.existsSync(lib.source_path)) { summary.missingDir += 1; continue; }
    const files = walkMediaFiles(lib.source_path, lib.media_type);
    summary.files += files.length;
    for (const file of files) {
      const prev = store.db.prepare('SELECT size, mtime_ms FROM processed_files WHERE file_path = ?').get(file.path);
      if (prev && Number(prev.size) === file.size && Number(prev.mtime_ms) === file.mtimeMs) {
        summary.alreadyProcessed += 1;
        continue;
      }
      const active = store.db.prepare(`SELECT id FROM jobs WHERE file_path = ? AND status IN ('queued','running') LIMIT 1`).get(file.path);
      if (active) { summary.alreadyQueued += 1; continue; }
      const { job, created } = store.createJob({ library: lib, filePath: file.path, sizeBytes: file.size, jobType: 'scan', target: {}, variables: { mediaType: lib.media_type } });
      if (created) {
        summary.queued += 1;
        log(`queued ${job.id} ${file.path} (library ${lib.name})`);
      } else {
        summary.alreadyQueued += 1;
      }
    }
  }
  return summary;
}

export function startScheduler(store, config, log = () => {}) {
  const scanMs = Math.max(5, Number(store.getSetting('scanIntervalSec', config.scanIntervalSec)) || 30) * 1000;
  const reconcileMs = Math.max(30, Number(store.getSetting('reconcileIntervalSec', config.reconcileIntervalSec)) || 300) * 1000;
  let scanTimer = null; let reconcileTimer = null; let busyScan = false; let busyReconcile = false;
  const runScan = async () => {
    if (busyScan) return;
    busyScan = true;
    try { await scanLibraries(store, log); } catch (e) { log(`scan error: ${e.message}`); }
    finally { busyScan = false; }
  };
  const runReconcile = async () => {
    if (busyReconcile) return;
    busyReconcile = true;
    try { await reconcileProfileFeedback(store, log); } catch (e) { log(`profile feedback error: ${e.message}`); }
    finally { busyReconcile = false; }
  };
  scanTimer = setInterval(runScan, scanMs);
  reconcileTimer = setInterval(runReconcile, reconcileMs);
  return {
    scanMs, reconcileMs, runScan, runReconcile,
    stop() { clearInterval(scanTimer); clearInterval(reconcileTimer); }
  };
}
