import type { IncomingMessage, ServerResponse } from 'node:http';

/** Minimal function used to verify the Vercel Node runtime works at all. */
export default function handler(
  _req: IncomingMessage,
  res: ServerResponse
): void {
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(
    JSON.stringify({
      ok: true,
      runtime: process.version,
      vercel: process.env.VERCEL ?? null,
      env: process.env.VERCEL_ENV ?? null,
    })
  );
}
