import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function createNodeApp({ config, agent }) {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '1024kb' }));
  app.use(express.static(path.join(__dirname, '..', 'public')));

  app.get('/api/health', (req, res) => res.json({ ok: true, name: 'processarr-node', version: '0.1.0-dev' }));
  app.get('/api/node/status', wrap(async (req, res) => res.json(agent.statusPayload())));
  app.post('/api/node/config', wrap(async (req, res) => {
    try {
      const status = await agent.updateSettings(req.body || {});
      res.json(status);
    } catch (e) {
      res.status(400).json({ ok: false, error: e.message });
    }
  }));
  app.post('/api/node/pause', wrap(async (req, res) => {
    const status = await agent.setPaused(req.body?.paused === true || req.body?.paused === 'true');
    res.json(status);
  }));
  app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'API route not found' }));
  app.use((err, req, res, next) => {
    console.error('node error:', err.message);
    if (res.headersSent) return next(err);
    res.status(500).json({ ok: false, error: err.message || 'Internal server error' });
  });
  return app;
}
