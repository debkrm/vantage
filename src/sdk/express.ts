import { Request, Response, NextFunction } from 'express';
import axios from 'axios';
import { loadConfig } from '../engine/config.js';
import { sanitizeTestCase, sanitizePath, RedactionConfig } from '../engine/redaction.js';

// Serialize record sends so cases reach the CLI in the order responses
// finished. Fire-and-forget posts can overtake each other, which breaks
// chronological replay for stateful flows (e.g. GET before POST).
let recordQueue: Promise<unknown> = Promise.resolve();

export const createVantageMiddleware = (redactionConfig?: RedactionConfig) => (req: Request, res: Response, next: NextFunction) => {
  if (process.env.VANTAGE_MODE !== 'record') {
    return next(); // If not in record mode, just pass through
  }

  // Load config dynamically per request to pick up changes, or we could load it once. Let's load once per request for now since dev mode restarts anyway.
  const config = loadConfig();
  // `vantage record -c` names the port it listens on, which --port can change.
  const recordPort = process.env.VANTAGE_RECORD_PORT || config.record_port || 6789;
  const ignorePaths = config.noise?.ignore_paths || [];
  const url = req.originalUrl || req.url;

  const shouldIgnore = ignorePaths.some(pattern => {
    if (pattern.startsWith('*.')) return url.endsWith(pattern.slice(1));
    return url.includes(pattern);
  });

  if (shouldIgnore) {
    return next();
  }
  
  console.log(`[Vantage SDK] Intercepting request: ${req.method} ${sanitizePath(url, redactionConfig ?? config.redaction)}`);

  // Intercept the response
  const originalSend = res.send;
  const originalJson = res.json;

  let responseBody: any = null;

  res.send = function (body: any) {
    responseBody = body;
    return originalSend.apply(this, [body]);
  };

  res.json = function (body: any) {
    responseBody = body;
    return originalJson.apply(this, [body]);
  };

  res.on('finish', () => {
    // Only parse body if it's JSON or an object
    let parsedBody = responseBody;
    try {
      if (typeof responseBody === 'string') {
        parsedBody = JSON.parse(responseBody);
      }
    } catch(e) {}

    const rawTestCase = {
      request: {
        method: req.method,
        path: req.originalUrl || req.url,
        headers: req.headers,
        body: req.body,
        query: req.query,
      },
      response: {
        status: res.statusCode,
        headers: res.getHeaders(),
        body: parsedBody,
      }
    };

    // Redact secrets in the app process too, so they never travel to or
    // persist in the CLI. saveTestCase sanitizes again as the final boundary.
    const testCase = sanitizeTestCase(rawTestCase as any, redactionConfig ?? config.redaction);

    // Send to the Vantage CLI server, queued behind earlier recordings
    recordQueue = recordQueue
      .then(() => axios.post(`http://127.0.0.1:${recordPort}/record`, testCase))
      .catch(() => {
        // Ignore errors if Vantage isn't running
      });
  });

  next();
};

export const vantageMiddleware = createVantageMiddleware();
