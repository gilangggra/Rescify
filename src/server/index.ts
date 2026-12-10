import cors from 'cors';
import express, { Express, NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import dispatchesRouter from './routes/dispatches';
import sheltersRouter from './routes/shelters';
import teamsRouter from './routes/teams';
import {
  describeStorage,
  getStorageBackend,
  isSharedStorage,
  loadSnapshot,
  saveSnapshot,
} from './store/persistence';
import { getStoreSnapshot, replaceStore, store } from './store/jsonStore';
import { sendError, sendSuccess } from './utils/response';

const app: Express = express();
const PORT = Number(process.env.PORT) || 3000;
const isCompiled =
  typeof __filename === 'string' ? __filename.endsWith('.js') : true;

app.use(cors());
app.use(express.json());

// Shared storage (Vercel Blob / S3) is the source of truth. Refresh the
// in-memory copy before each API request so every instance sees the latest data.
app.use('/api', async (_req: Request, _res: Response, next: NextFunction) => {
  if (isSharedStorage()) {
    try {
      const snapshot = await loadSnapshot();
      if (snapshot) replaceStore(snapshot);
    } catch (error) {
      console.error(`[store] Failed to refresh from ${describeStorage()}:`, error);
    }
  }
  next();
});

// For mutations, persist before sending the success response so the next
// request (possibly handled by another instance) already sees the change.
app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }

  const sendJson = res.json.bind(res);
  res.json = ((body: unknown) => {
    if (res.statusCode >= 200 && res.statusCode < 300) {
      void saveSnapshot(getStoreSnapshot()).finally(() => {
        sendJson(body);
      });
      return res;
    }
    return sendJson(body);
  }) as Response['json'];

  next();
});

app.use((err: Error & { status?: number }, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    sendError(res, 400, 'Invalid JSON payload');
    return;
  }
  next(err);
});

app.get('/api/health', (_req: Request, res: Response) => {
  const totalOccupancy = store.shelters.reduce((sum, s) => sum + s.current_occupancy, 0);
  const totalCapacity = store.shelters.reduce((sum, s) => sum + s.max_capacity, 0);
  const activeDispatches = store.emergency_dispatches.filter((d) => d.status === 'Active').length;
  const standbyTeams = store.response_teams.filter((t) => t.status === 'Standby').length;

  sendSuccess(res, 200, 'Rescify API is running', {
    status: 'ok',
    storage:
      getStorageBackend() === 'memory'
        ? 'in-memory-json'
        : `${getStorageBackend()}-json`,
    persistence_target: describeStorage(),
    counts: {
      shelters: store.shelters.length,
      total_occupancy: totalOccupancy,
      total_capacity: totalCapacity,
      response_teams: store.response_teams.length,
      standby_teams: standbyTeams,
      dispatches: store.emergency_dispatches.length,
      active_dispatches: activeDispatches,
    },
    timestamp: new Date().toISOString(),
  });
});

app.use('/api/shelters', sheltersRouter);
app.use('/api/teams', teamsRouter);
app.use('/api/dispatches', dispatchesRouter);

app.use('/api/*', (_req: Request, res: Response) => {
  sendError(res, 404, 'API endpoint not found');
});

// Final safety net: return JSON (not an HTML error page) for route errors.
app.use((err: Error, _req: Request, res: Response, next: NextFunction) => {
  console.error('Unhandled application error:', err);
  if (res.headersSent) {
    next(err);
    return;
  }
  sendError(res, 500, 'Internal server error');
});

async function setupFrontend(expressApp: Express): Promise<void> {
  if (process.env.VERCEL) {
    return;
  }

  if (!isCompiled && process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test') {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    expressApp.use(vite.middlewares);
    return;
  }

  // __dirname is dist/server/server when compiled, src/server under ts-node.
  const clientDistDir = isCompiled
    ? path.resolve(__dirname, '../../public')
    : path.resolve(__dirname, '../../dist/public');

  if (fs.existsSync(clientDistDir)) {
    expressApp.use(express.static(clientDistDir));
    expressApp.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(clientDistDir, 'index.html'));
    });
  }
}

export const ready = (async () => {
  if (getStorageBackend() !== 'memory') {
    try {
      const snapshot = await loadSnapshot();
      if (snapshot) {
        replaceStore(snapshot);
        console.log(`[store] Loaded persisted data from ${describeStorage()}`);
      } else {
        // First boot: write the seed data so the target exists and is inspectable.
        await saveSnapshot(getStoreSnapshot());
        console.log(`[store] No persisted data found; seeding ${describeStorage()}`);
      }
    } catch (error) {
      console.error(
        `[store] Failed to load data from ${describeStorage()}; using seed data.`,
        error
      );
    }
  }

  await setupFrontend(app);
})();

const isMainModule =
  typeof require !== 'undefined' &&
  typeof module !== 'undefined' &&
  require.main === module;

if (isMainModule) {
  ready.then(() => {
    app.listen(PORT, () => {
      console.log(`Rescify Command Center running on http://localhost:${PORT}`);
    });
  });
}

export default app;
