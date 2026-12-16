import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { accountPolicy, handleAccount, reserveAssessment, userIdFor } from './account.mjs';

const upstream = new URL(process.env.SURVEY_API_URL ??
  'https://kangleelab-legacy-489345092369.northamerica-northeast2.run.app/surveys');
const surveys = new Map([
  ['anxiety_moderate', ['dass', 'anxiety']],
  ['depression_moderate', ['dass', 'depression']],
  ['stress_moderate', ['dass', 'stress']],
]);
const multiclassUpstream = new URL(process.env.SURVEY_MULTICLASS_API_URL ||
  'https://kangleelab-modern-489345092369.northamerica-northeast2.run.app/surveys');
const multiclassRoutes = new Set([
  'anxiety_multiclass_v2',
  'depression_multiclass',
  'stress_multiclass',
]);
const multiclassModes = new Set(
  Array.from(multiclassRoutes, (id) => id.replaceAll('_', '-')));
const assets = new Map([
  ['/locale.js', ['locale.js', 'text/javascript']],
  ['/zh-CN.json', ['zh-CN.json', 'application/json']],
  ['/dass-zh-CN.json', ['dass-zh-CN.json', 'application/json']],
  ['/support', ['support.html', 'text/html']],
  ['/privacy', ['privacy.html', 'text/html']],
  ['/terms', ['terms.html', 'text/html']],
  ['/styles.css', ['styles.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/account.js', ['account.js', 'text/javascript']],
  ['/profile-details.js', ['profile-details.js', 'text/javascript']],
  ['/question-order.js', ['question-order.js', 'text/javascript']],
  ['/favicon.png', ['favicon.png', 'image/png']],
  ['/apple-touch-icon.png', ['apple-touch-icon.png', 'image/png']],
]);
const publisher = /^ca-pub-\d{16}$/.test(process.env.ADSENSE_PUBLISHER_ID ?? '') ? process.env.ADSENSE_PUBLISHER_ID : '';
const slot = /^\d+$/.test(process.env.ADSENSE_DISPLAY_SLOT_ID ?? '') ? process.env.ADSENSE_DISPLAY_SLOT_ID : '';
const basePolicy = "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': [basePolicy, accountPolicy].filter(Boolean).join('; '),
};

function send(response, status, body, type = 'application/json', extraHeaders = {}) {
  const contentType = type.startsWith('image/') ? type : type + '; charset=utf-8';
  response.writeHead(status, { ...headers, 'Content-Type': contentType, ...extraHeaders });
  response.end(body);
}

async function sendHome(response) {
  let html = await readFile(new URL('./public/index.html', import.meta.url), 'utf8');
  html = html.replace('<!-- ADSENSE_ACCOUNT -->', publisher
    ? '<meta name="google-adsense-account" content="' + publisher + '">' : '');
  if (!publisher || !slot) {
    return send(response, 200, html.replace('<!-- DISPLAY_AD -->', ''), 'text/html');
  }

  const nonce = randomBytes(16).toString('base64');
  const policy = [
    basePolicy,
    "script-src 'nonce-" + nonce + "' 'strict-dynamic' 'unsafe-inline' 'unsafe-eval' https: http:",
    "style-src 'self' 'unsafe-inline' https:",
    "img-src 'self' data: https:",
    "font-src 'self' data: https:",
    "frame-src 'self' https:",
    "connect-src 'self' https:",
    "worker-src 'self' blob:",
  ].join('; ');
  html = html.replace('src="/app.js"', 'src="/app.js" nonce="' + nonce + '"')
    .replace('<!-- DISPLAY_AD -->',
      '<aside class="display-ad" aria-label="Advertisement" hidden>' +
      '<ins class="adsbygoogle" data-ad-client="' + publisher + '" data-ad-slot="' + slot +
      '" data-ad-format="auto" data-full-width-responsive="true"></ins></aside>');
  return send(response, 200, html, 'text/html', { 'Content-Security-Policy': policy });
}

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function readJson(request, maxBytes = 8192) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new RequestError(415, 'Expected a JSON request.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxBytes) throw new RequestError(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks));
  } catch {
    throw new RequestError(400, 'Invalid JSON request.');
  }
}

async function forward(request, response, path, target, fallbackFile) {
  let body;
  if (request.method === 'POST') {
    const submission = await readJson(request);
    const supported = [...surveys.values()].some(([survey, mode]) =>
      submission?.survey === survey && submission?.mode === mode);
    const multiclass = submission?.survey === 'dass_multiclass' &&
      multiclassModes.has(submission.mode);
    if ((!supported && !multiclass) || !submission.data || typeof submission.data !== 'object' ||
        Array.isArray(submission.data) || !Number.isFinite(submission.duration) || submission.duration < 0) {
      return send(response, 400, '{"message":"Invalid survey submission."}');
    }
    if (request.headers.authorization !== undefined) {
      const userId = await userIdFor(request);
      if (!userId) return send(response, 401, '{"message":"Your session could not be verified. Sign in again."}');
      let retryAfter;
      try {
        retryAfter = await reserveAssessment(userId);
      } catch {
        return send(response, 503, '{"message":"Assessment limits are temporarily unavailable. Please try again."}');
      }
      if (retryAfter > 0) {
        const minutes = Math.ceil(retryAfter / 60);
        return send(response, 429, JSON.stringify({
          message: `You’ve reached the limit of five assessments per hour. Try again in about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`,
        }), 'application/json', { 'Retry-After': String(retryAfter) });
      }
    }
    if (multiclass) target = multiclassUpstream;
    body = JSON.stringify(submission);
  }

  const endpoint = new URL(target.href);
  endpoint.pathname = target.pathname.replace(/\/$/, '') + path;
  try {
    const result = await fetch(endpoint, {
      method: request.method,
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(fallbackFile ? 5000 : 30_000),
    });
    if (!fallbackFile || result.ok) {
      return send(response, result.status, JSON.stringify(await result.json()));
    }
  } catch (error) {
    if (!fallbackFile) {
      console.warn('Cloud Run survey request failed', error.cause?.code ?? error.name);
      return send(response, 502, '{"message":"The app could not reach the scoring service.","code":"SCORING_UNAVAILABLE"}');
    }
  }
  return send(response, 200, await readFile(fallbackFile));
}

export async function handleRequest(request, response, route) {
  let accountRequest = false;
  try {
    const path = route ?? new URL(request.url, 'http://localhost').pathname;
    accountRequest = path.startsWith('/api/account/');
    if (accountRequest) {
      const [status, payload] = await handleAccount(request, path, readJson);
      return send(response, status, JSON.stringify(payload));
    }
    if (request.method === 'GET' && path === '/') return await sendHome(response);
    if (request.method === 'GET' && path === '/ads.txt' && publisher) {
      return send(response, 200, 'google.com, ' + publisher.slice(3) + ', DIRECT, f08c47fec0942fa0\n', 'text/plain');
    }
    if (request.method === 'GET' && assets.has(path)) {
      const [file, type] = assets.get(path);
      const asset = new URL('./public/' + file, import.meta.url);
      return send(response, 200, await readFile(asset), type);
    }
    const survey = path.slice('/api/survey/'.length);
    if (request.method === 'GET' && path.startsWith('/api/survey/')) {
      if (multiclassRoutes.has(survey)) {
        return await forward(request, response, '/survey/' + survey, multiclassUpstream);
      }
      if (surveys.has(survey)) {
        const fallbackFile = new URL('./public/survey-definitions/' + survey + '.json', import.meta.url);
        return await forward(request, response, '/survey/' + survey, upstream, fallbackFile);
      }
    }
    if (request.method === 'POST' && path === '/api/results') {
      return await forward(request, response, '/results', upstream);
    }
    return send(response, 404, '{"message":"Page not found."}');
  } catch (error) {
    if (error instanceof RequestError) {
      if (error.status === 413) response.setHeader('Connection', 'close');
      return send(response, error.status, JSON.stringify({ message: error.message }));
    }
    if (accountRequest) return send(response, 502, '{"message":"Account data is temporarily unavailable."}');
    return send(response, 502, '{"message":"The survey service is temporarily unavailable."}');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 3000);
  const host = process.env.HOST ?? '127.0.0.1';
  createServer(handleRequest).listen(port, host, () => console.log('Stillpoint listening on port ' + port));
}
