import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';

async function listen(handler) {
  const server = createServer(handler).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, origin: `http://127.0.0.1:${server.address().port}` };
}

async function readJson(request) {
  let body = '';
  for await (const chunk of request) body += chunk;
  return JSON.parse(body);
}

const userId = 'user_smoke';
const issuer = 'https://clerk.example.test';
const score = { probability: 0.25 };
const submission = { survey: 'dass', mode: 'anxiety', duration: 1, data: { Q1: 0 } };
const severitySubmission = { ...submission, survey: 'dass_multiclass', mode: 'stress-multiclass' };
const severityScore = { severity: 'mild' };
let savedProfile;
const fixture = await listen(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  response.setHeader('Content-Type', 'application/json');
  try {
    if (request.method === 'POST' && ['/surveys/results', '/severity/results'].includes(url.pathname)) {
      const severity = url.pathname === '/severity/results';
      assert.deepEqual(await readJson(request), severity ? severitySubmission : submission);
      response.end(JSON.stringify(severity ? severityScore : score));
      return;
    }
    if (url.pathname === '/rest/v1/rpc/stillpoint_reserve_assessment') {
      assert.equal(request.method, 'POST');
      assert.equal(request.headers.apikey, 'smoke-fixture-key');
      assert.deepEqual(await readJson(request), { p_user_id: userId });
      response.end('0');
      return;
    }
    assert.equal(url.pathname, '/rest/v1/stillpoint_profiles');
    assert.equal(request.headers.apikey, 'smoke-fixture-key');
    if (request.method === 'POST') {
      assert.equal(url.searchParams.get('on_conflict'), 'user_id');
      savedProfile = await readJson(request);
      assert.equal(savedProfile.user_id, userId);
    } else {
      assert.equal(request.method, 'GET');
      assert.equal(url.searchParams.get('user_id'), `eq.${userId}`);
    }
    response.end(JSON.stringify(savedProfile ? [savedProfile] : []));
  } catch (error) {
    console.error(error);
    response.writeHead(500).end('{}');
  }
});

const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const signedPart = [encode({ alg: 'RS256', typ: 'JWT' }), encode({
  iss: issuer, sub: userId, sid: 'sess_smoke', iat: now, nbf: now - 5, exp: now + 600,
})].join('.');
const token = signedPart + '.' + sign('RSA-SHA256', Buffer.from(signedPart), privateKey).toString('base64url');
const publishableKey = 'pk_test_' + Buffer.from('clerk.example.test$').toString('base64');
Object.assign(process.env, {
  CLERK_PUBLISHABLE_KEY: publishableKey,
  CLERK_SECRET_KEY: '',
  CLERK_JWT_KEY: publicKey.export({ type: 'spki', format: 'pem' }),
  CLERK_ALLOW_NATIVE_SESSIONS: 'true',
  SUPABASE_URL: fixture.origin,
  SUPABASE_SECRET_KEY: 'smoke-fixture-key',
  SURVEY_API_URL: fixture.origin + '/surveys',
  SURVEY_MULTICLASS_API_URL: fixture.origin + '/severity',
});

let app;
try {
  const { default: handler } = await import('../api/index.mjs');
  app = await listen(handler);
  async function request(path, status, options) {
    const response = await fetch(app.origin + path, { ...options, signal: AbortSignal.timeout(5000) });
    const content = await response.text();
    assert.equal(response.status, status, `${path}: ${content}`);
    return content;
  }
  assert.match(await request('/api/index?__stillpoint_path=/', 200), /Stillpoint/i);
  assert.deepEqual(JSON.parse(await request('/api/index?__stillpoint_path=/api/account/config', 200)), {
    enabled: true, publishableKey, issuer,
  });
  const profilePath = '/api/index?__stillpoint_path=/api/account/profile';
  await request(profilePath, 401);
  await request(profilePath, 401, { headers: { Authorization: 'Bearer invalid' } });

  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const profile = { name: 'Smoke Fixture', age: 30, gender: 'Other', ethnicity: 'South Asian' };
  const expected = { profile: { ...profile, date_of_birth: null, region: 'East' } };
  const saved = await request(profilePath, 200, { method: 'PUT', headers, body: JSON.stringify(profile) });
  assert.deepEqual(JSON.parse(saved), expected);
  assert.deepEqual(JSON.parse(await request(profilePath, 200, { headers })), expected);

  const resultsPath = '/api/index?__stillpoint_path=/api/results';
  const postScore = (body, status, authHeaders) => request(resultsPath, status, {
    method: 'POST', headers: authHeaders ?? { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  await postScore({}, 400);
  assert.deepEqual(JSON.parse(await postScore(submission, 200)), score);
  assert.deepEqual(JSON.parse(await postScore(severitySubmission, 200, headers)), severityScore);
  console.log('Web, native session, profile persistence, and scoring proxy smoke checks passed.');
} finally {
  app?.server.close();
  fixture.server.close();
}
