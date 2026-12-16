import { t } from './locale.js';

let clerk;

function loadScript(src, publishableKey) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.crossOrigin = 'anonymous';
    if (publishableKey) script.dataset.clerkPublishableKey = publishableKey;
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
}

export async function initializeAccount(onSession, onUnavailable) {
  const accountButton = document.querySelector('#account-button');
  const manageAccount = document.querySelector('#manage-account');
  const unavailable = (message) => {
    onUnavailable(message);
    accountButton.disabled = false;
    accountButton.addEventListener('click', () => { window.location.hash = '#profile'; });
  };
  try {
    const response = await fetch('/api/account/config');
    if (!response.ok) throw new Error('Account configuration unavailable');
    const { enabled, issuer, publishableKey } = await response.json();
    if (!enabled) {
      unavailable('Sign-in is not configured for this deployment.');
      return;
    }
    await loadScript(issuer + '/npm/@clerk/ui@1/dist/ui.browser.js');
    await loadScript(issuer + '/npm/@clerk/clerk-js@6/dist/clerk.browser.js', publishableKey);
    clerk = window.Clerk;
    await clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } });

    accountButton.disabled = false;
    accountButton.addEventListener('click', async () => {
      try {
        if (clerk.session) await clerk.signOut();
        else clerk.openSignIn({ fallbackRedirectUrl: '/#profile', signUpFallbackRedirectUrl: '/#profile' });
      } catch {
        onUnavailable();
        window.location.hash = '#profile';
      }
    });
    manageAccount.addEventListener('click', () => {
      try {
        if (clerk.session) clerk.openUserProfile();
      } catch {
        onUnavailable('Couldn’t open account settings. Try again.');
      }
    });

    let previous;
    const update = () => {
      const id = clerk.session?.id ?? null;
      accountButton.textContent = t(id ? 'Sign out' : 'Sign in');
      manageAccount.hidden = !id;
      if (id !== previous) {
        previous = id;
        onSession(id);
      }
    };
    clerk.addListener(update);
    update();
  } catch {
    unavailable();
  }
}

export async function accountSessionToken(sessionId) {
  const session = clerk?.session;
  if (session?.id !== sessionId) throw new Error('Session changed');
  const token = await session.getToken();
  if (!token || clerk.session?.id !== sessionId) throw new Error('Sign in to continue.');
  return token;
}

export async function accountRequest(path, sessionId, method = 'GET', data) {
  const token = await accountSessionToken(sessionId);
  const headers = { Authorization: 'Bearer ' + token };
  if (data) headers['Content-Type'] = 'application/json';
  const response = await fetch('/api/account/' + path, { method, headers, body: data && JSON.stringify(data) });
  const payload = await response.json();
  if (clerk.session?.id !== sessionId) throw new Error('Session changed');
  if (!response.ok) throw new Error(payload.message ?? 'Account request failed');
  return payload;
}
