import { loadServerConfig } from './config.js';
import { Store } from './db.js';
import { createServerApp } from './app.js';
import { startScheduler } from './scanner.js';

export function createRuntime(options = {}) {
  const config = loadServerConfig(options.configPath);
  if (options.dataDir) config.dataDir = options.dataDir;
  if (options.port !== undefined) config.port = Number(options.port);
  const store = new Store(config);
  const app = createServerApp({ config, store });
  return { config, store, app };
}

export function startServer(options = {}) {
  const { config, store, app } = createRuntime(options);
  const server = app.listen(config.port, config.host, () => {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : config.port;
    console.log(`processarr server: http://${config.host}:${port}  data=${config.dataDir}`);
  });
  const scheduler = options.scheduler === false ? null : startScheduler(store, config, (msg) => console.log(msg));
  return {
    server, store, config, scheduler,
    async close() {
      if (scheduler) scheduler.stop();
      await new Promise((resolve) => server.close(resolve));
      store.close();
    }
  };
}

if (process.argv[1] && process.argv[1].endsWith('index.js')) {
  const runtime = startServer();
  const shutdown = async () => { try { await runtime.close(); } catch (e) {} process.exit(0); };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
