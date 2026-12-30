import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

export const DEFAULT_SERVER_CONFIG = {
  port: 8787,
  host: '0.0.0.0',
  dataDir: './data',
  scanIntervalSec: 30,
  reconcileIntervalSec: 300
};

export function loadServerConfig(configPath = process.env.PROCESSARR_SERVER_CONFIG || path.join(process.cwd(), 'server.yaml')) {
  let fileConfig = {};
  if (configPath && fs.existsSync(configPath)) {
    const parsed = YAML.parse(fs.readFileSync(configPath, 'utf8')) || {};
    fileConfig = parsed && typeof parsed === 'object' ? parsed : {};
  }
  const cfg = { ...DEFAULT_SERVER_CONFIG, ...fileConfig };
  if (process.env.PROCESSARR_PORT) cfg.port = Number(process.env.PROCESSARR_PORT);
  if (process.env.PROCESSARR_HOST) cfg.host = process.env.PROCESSARR_HOST;
  if (process.env.PROCESSARR_DATA_DIR) cfg.dataDir = process.env.PROCESSARR_DATA_DIR;
  if (process.env.PROCESSARR_SCAN_INTERVAL_SEC) cfg.scanIntervalSec = Number(process.env.PROCESSARR_SCAN_INTERVAL_SEC);
  if (process.env.PROCESSARR_RECONCILE_INTERVAL_SEC) cfg.reconcileIntervalSec = Number(process.env.PROCESSARR_RECONCILE_INTERVAL_SEC);
  cfg.configPath = configPath;
  cfg.dataDir = path.resolve(String(cfg.dataDir));
  cfg.port = Number(cfg.port) || DEFAULT_SERVER_CONFIG.port;
  cfg.scanIntervalSec = Math.max(5, Number(cfg.scanIntervalSec) || DEFAULT_SERVER_CONFIG.scanIntervalSec);
  cfg.reconcileIntervalSec = Math.max(30, Number(cfg.reconcileIntervalSec) || DEFAULT_SERVER_CONFIG.reconcileIntervalSec);
  return cfg;
}
