import type { IncomingMessage, ServerResponse } from 'node:http';

type RequestHandler = (req: IncomingMessage, res: ServerResponse) => void;

let app: RequestHandler | null = null;
let initError: unknown = null;

try {
  // Loaded via require so a module-initialization failure can be caught and
  // returned as JSON instead of Vercel's plain-text FUNCTION_INVOCATION_FAILED.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const loaded = require('../src/server/index') as {
    default?: RequestHandler;
  };
  app = loaded.default ?? (loaded as unknown as RequestHandler);
} catch (error) {
  initError = error;
  console.error('[api] Express app failed to initialize:', error);
}

export default function handler(
  req: IncomingMessage,
  res: ServerResponse
): void {
  if (app) {
    app(req, res);
    return;
  }

  const error = initError as Error | undefined;
  res.statusCode = 500;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(
    JSON.stringify({
      success: false,
      message: 'API failed to initialize',
      error: error?.message ?? String(initError),
      stack: error?.stack?.split('\n').slice(0, 12) ?? null,
    })
  );
}
