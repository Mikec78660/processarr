import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import YAML from 'yaml';

export const DEFAULT_NODE_CONFIG = {
  name: os.hostname(),
  port: 8788,
  host: '0.0.0.0',
  dataDir: './data',
  serverUrl: '',
  token: '',
  gpu: 'auto',
  concurrency: 1,
  pollMs: 2000,
  ffmpeg: process.env.PROCESSARR_FFMPEG || 'ffmpeg'
};

export function loadNodeBootstrap(configPath = process.env.PROCESSARR_NODE_CONFIG || path.join(process.cwd(), 'node.yaml')) {
  let fileConfig = {};
  if (configPath && fs.existsSync(configPath)) {
    const parsed = YAML.parse(fs.readFileSync(configPath, 'utf8')) || {};
    fileConfig = parsed && typeof parsed === 'object' ? parsed : {};
  }
  const cfg = { ...DEFAULT_NODE_CONFIG, ...fileConfig };
  if (process.env.PROCESSARR_NODE_PORT) cfg.port = Number(process.env.PROCESSARR_NODE_PORT);
  if (process.env.PROCESSARR_NODE_HOST) cfg.host = process.env.PROCESSARR_NODE_HOST;
  if (process.env.PROCESSARR_NODE_DATA_DIR) cfg.dataDir = process.env.PROCESSARR_NODE_DATA_DIR;
  if (process.env.PROCESSARR_NODE_SERVER_URL) cfg.serverUrl = process.env.PROCESSARR_NODE_SERVER_URL;
  if (process.env.PROCESSARR_NODE_TOKEN) cfg.token = process.env.PROCESSARR_NODE_TOKEN;
  if (process.env.PROCESSARR_NODE_NAME) cfg.name = process.env.PROCESSARR_NODE_NAME;
  if (process.env.PROCESSARR_NODE_GPU) cfg.gpu = process.env.PROCESSARR_NODE_GPU;
  if (process.env.PROCESSARR_NODE_CONCURRENCY) cfg.concurrency = Number(process.env.PROCESSARR_NODE_CONCURRENCY);
  cfg.port = Number(cfg.port) || DEFAULT_NODE_CONFIG.port;
  cfg.host = String(cfg.host || '0.0.0.0');
  cfg.dataDir = path.resolve(String(cfg.dataDir || './data'));
  cfg.gpu = String(cfg.gpu || 'auto');
  cfg.concurrency = Math.max(1, Number(cfg.concurrency) || 1);
  cfg.pollMs = Math.max(1000, Number(cfg.pollMs) || 2000);
  cfg.name = String(cfg.name || os.hostname());
  cfg.serverUrl = String(cfg.serverUrl || '').trim().replace(/\/+$/, '');
  cfg.token = String(cfg.token || '').trim();
  cfg.configPath = configPath;
  return cfg;
}
