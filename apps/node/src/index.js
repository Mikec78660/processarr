import { loadNodeBootstrap } from './config.js';
import { NodeAgent } from './agent.js';
import { createNodeApp } from './app.js';

export function startNode(options = {}) {
  const bootstrap = options.bootstrap || loadNodeBootstrap(options.configPath);
  if (options.dataDir) bootstrap.dataDir = options.dataDir;
  const agent = new NodeAgent(bootstrap);
  const app = createNodeApp({ config: bootstrap, agent });
  const server = app.listen(bootstrap.port, bootstrap.host, () => {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : bootstrap.port;
    console.log(`processarr node "${bootstrap.name}" WebUI: http://${bootstrap.host}:${port}`);
  });
  if (options.startAgent !== false) agent.start().catch((e) => console.error('node agent start error:', e.message));
  return {
    server, agent, config: bootstrap,
    async close() {
      agent.stop();
      await new Promise((resolve) => server.close(resolve));
    }
  };
}

if (process.argv[1] && process.argv[1].endsWith('index.js')) {
  const runtime = startNode();
  const shutdown = async () => { try { await runtime.close(); } catch (e) {} process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
