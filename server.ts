import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { createExpressApp } from './src/server/app.ts';
import { startBackgroundJobs, stopBackgroundJobs } from './src/server/jobs/cron.ts';
import { initSocketServer } from './src/server/sockets/index.ts';

async function bootstrap() {
  const app = createExpressApp();
  const httpServer = http.createServer(app);
  initSocketServer(httpServer);
  startBackgroundJobs();

  const isProd = process.env.NODE_ENV === 'production';
  const distDir = path.resolve(process.cwd(), 'dist');

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT || 3000);
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`CampusConnect server running at http://0.0.0.0:${port}`);
  });

  const shutdown = () => {
    stopBackgroundJobs();
    httpServer.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

bootstrap().catch((err) => {
  console.error('Failed to start CampusConnect server:', err);
  process.exit(1);
});
