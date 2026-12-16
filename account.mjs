import { ageFromBirthDate, regionFromEthnicity } from './public/profile-details.js';
import { explainResult, handleChat } from './chat.mjs';

const publishableKey = process.env.CLERK_PUBLISHABLE_KEY;
const secretKey = process.env.CLERK_SECRET_KEY;
const jwtKey = process.env.CLERK_JWT_KEY?.replaceAll('\\n', '\n');
const appOrigin = process.env.APP_ORIGIN ? new URL(process.env.APP_ORIGIN).origin : null;
const allowNativeSessions = process.env.CLERK_ALLOW_NATIVE_SESSIONS === 'true';
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SECRET_KEY;
const keyPayload = /^pk_(?:test|live)_([\w+/=-]+)$/.exec(publishableKey ?? '')?.[1];
const clerkHost = keyPayload && /^([a-z0-9-]+(?:\.[a-z0-9-]+)+)\$$/i.exec(Buffer.from(keyPayload, 'base64').toString())?.[1];
const issuer = clerkHost ? 'https://' + clerkHost : null;
const authorizedParties = [
  ...(appOrigin ? [appOrigin] : []),
  ...(issuer === 'https://clerk.stillpoint-ai.app'
    ? ['https://stillpoint-ai.app', 'https://www.stillpoint-ai.app']
    : appOrigin ? [] : ['http://127.0.0.1:' + (process.env.PORT ?? 3000)]),
];

export const accountConfig = {
  enabled: Boolean(issuer && (secretKey || jwtKey) && supabaseUrl && supabaseKey),
  publishableKey,
  issuer,
};

export const accountPolicy = accountConfig.enabled ? [
  "script-src 'self' " + issuer + ' https://challenges.cloudflare.com https://*.protect.clerk.com',
  "connect-src 'self' " + issuer + ' https://img.clerk.com https://*.clerk-telemetry.com https://clerk-telemetry.com https://challenges.cloudflare.com https://*.protect.clerk.com:*',
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https://img.clerk.com",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "frame-src 'self' " + issuer + ' https://challenges.cloudflare.com https://*.protect.clerk.com',
].join('; ') : '';

const moods = new Set(['anxiety_moderate', 'depression_moderate', 'stress_moderate', 'okay']);
const genders = new Set(['', 'Male', 'Female', 'Other']);
const ethnicities = new Set([
  '', 'Black', 'East Asian', 'Indigenous', 'Latino or Hispanic', 'Middle Eastern or North African',
  'Pacific Islander', 'South Asian', 'Southeast Asian', 'Caucasian', 'White', 'Mixed or multiple ethnicities',
  'Other', 'Prefer not to say',
]);

export async function userIdFor(request) {
  const token = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
  if (!token) return null;
  const { verifyToken } = await import('@clerk/backend');
  try {
    const claims = await verifyToken(token, { secretKey, jwtKey, issuer, authorizedParties });
    const trustedClient = authorizedParties.includes(claims.azp) || (allowNativeSessions && claims.azp === undefined);
    if (claims.iss === issuer && trustedClient && claims.sid && typeof claims.sub === 'string' && claims.sub.startsWith('user_')) {
      return claims.sub;
    }
    console.warn('Account session rejected', !trustedClient ? 'origin' : 'session claims');
    return null;
  } catch (error) {
    console.warn('Clerk session verification failed', error?.reason ?? error?.name);
    return null;
  }
}

export async function reserveAssessment(userId) {
  const retryAfter = await database('rpc/stillpoint_reserve_assessment', {}, 'POST', { p_user_id: userId }, true);
  if (!Number.isInteger(retryAfter) || retryAfter < 0) throw new Error('Invalid assessment quota response');
  return retryAfter;
}

async function database(table, params, method = 'GET', row, returnRow = false) {
  const url = new URL('/rest/v1/' + table, supabaseUrl);
  url.search = new URLSearchParams(params);
  const headers = { apikey: supabaseKey };
  if (supabaseKey.startsWith('eyJ')) headers.Authorization = 'Bearer ' + supabaseKey;
  if (method === 'POST') {
    headers['Content-Type'] = 'application/json';
    headers.Prefer = 'resolution=merge-duplicates,return=' + (returnRow ? 'representation' : 'minimal');
  }
  const response = await fetch(url, {
    method, headers, body: row && JSON.stringify(row), redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    console.warn('Account storage request failed', table, method, response.status, error?.code);
    throw new Error('Account storage request failed');
  }
  return method === 'GET' || returnRow ? response.json() : undefined;
}

function publicProfile(row) {
  return {
    age: ageFromBirthDate(row.date_of_birth) ?? row.age,
    gender: row.gender,
    ethnicity: row.ethnicity,
    name: row.name ?? '',
    date_of_birth: row.date_of_birth ?? null,
    region: regionFromEthnicity(row.ethnicity),
  };
}

export async function handleAccount(request, path, readJson) {
  if (path === '/api/account/config' && request.method === 'GET') {
    const { enabled } = accountConfig;
    return [200, enabled ? { enabled, publishableKey, issuer } : { enabled }];
  }

  const routes = {
    '/api/account/profile': ['GET', 'PUT', 'DELETE'],
    '/api/account/feelings': ['GET', 'PUT', 'DELETE'],
    '/api/account/chat': ['POST'],
    '/api/account/result-explanation': ['POST'],
  };
  if (!routes[path]?.includes(request.method)) return [404, { message: 'Page not found.' }];
  if (!accountConfig.enabled) return [503, { message: 'Accounts are unavailable.' }];
  const id = await userIdFor(request);
  if (!id) {
    return [401, { message: request.headers.authorization
      ? 'Your session could not be verified. Sign out and sign back in.'
      : 'Sign in to continue.' }];
  }
  if (path === '/api/account/chat') return handleChat(id, await readJson(request, 52_000));
  if (path === '/api/account/result-explanation') return explainResult(id, await readJson(request));
  const filter = { user_id: 'eq.' + id };

  if (path === '/api/account/profile') {
    if (request.method === 'GET') {
      const [row] = await database('stillpoint_profiles', { ...filter, limit: 1 });
      return [200, { profile: row ? publicProfile(row) : null }];
    }
    if (request.method === 'DELETE') {
      await database('stillpoint_profiles', filter, 'DELETE');
      return [200, {}];
    }
    const data = await readJson(request);
    const { age, gender, ethnicity, name, date_of_birth: birthDate } = data ?? {};
    const birthAge = ageFromBirthDate(birthDate);
    if (birthDate !== undefined && birthDate !== null && (birthAge === null || birthAge < 16 || birthAge > 120)) {
      return [400, { message: 'Enter a valid date of birth for an age between 16 and 120.' }];
    }
    if (name !== undefined && (typeof name !== 'string' || name.trim().length > 100)) {
      return [400, { message: 'Enter a name of up to 100 characters.' }];
    }
    if (birthDate === undefined && age != null && (!Number.isInteger(age) || age < 16 || age > 120)) {
      return [400, { message: 'Enter a whole-number age between 16 and 120.' }];
    }
    if (!genders.has(gender) || !ethnicities.has(ethnicity)) {
      return [400, { message: 'Choose gender and ethnicity from the profile options.' }];
    }
    const [saved] = await database('stillpoint_profiles', { on_conflict: 'user_id' }, 'POST',
      { user_id: id, age: birthDate === undefined ? age : birthAge, gender, ethnicity,
        region: regionFromEthnicity(ethnicity), name: name?.trim(), date_of_birth: birthDate }, true);
    if (!saved || saved.user_id !== id) throw new Error('Profile save did not return the expected row');
    return [200, { profile: publicProfile(saved) }];
  }

  if (request.method === 'GET') {
    const feelings = await database('stillpoint_feelings',
      { ...filter, select: 'day,mood', order: 'day.desc', limit: 30 });
    return [200, { feelings }];
  }
  const { day, mood } = await readJson(request) ?? {};
  const timestamp = typeof day === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(day) ? Date.parse(day) : NaN;
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== day) {
    return [400, { message: 'Enter a valid date.' }];
  }
  if (request.method === 'DELETE') {
    await database('stillpoint_feelings', { ...filter, day: 'eq.' + day }, 'DELETE');
    return [200, {}];
  }
  if (!moods.has(mood) || Math.abs(Date.now() - timestamp) > 2 * 86_400_000) {
    return [400, { message: 'Choose how you feel today.' }];
  }
  const [saved] = await database('stillpoint_feelings', { on_conflict: 'user_id,day' }, 'POST',
    { user_id: id, day, mood }, true);
  if (!saved || saved.user_id !== id || saved.day !== day || saved.mood !== mood) {
    throw new Error('Daily feeling save did not return the expected row');
  }
  return [200, { feeling: { day: saved.day, mood: saved.mood } }];
}
