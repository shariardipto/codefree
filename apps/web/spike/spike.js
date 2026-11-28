// SPDX-License-Identifier: Apache-2.0
// P0-11 sign-in check (doc/11 Gate A5). Same-origin calls only, and text is set with textContent, never as HTML.
// The web shell replaces this page in P1-12.

const byId = (id) => document.getElementById(id);
const status = byId('status');
const details = byId('me');
const signOutButton = byId('signout');

async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

function show(text, body) {
  status.textContent = text;
  details.hidden = body === undefined;
  details.textContent = body === undefined ? '' : JSON.stringify(body, null, 2);
}

async function refresh() {
  const res = await fetch('/api/v1/me');
  const body = await readJson(res);
  signOutButton.hidden = !res.ok;
  if (res.ok) {
    const who = body.user?.email || body.user?.name || 'an unnamed user';
    show(`Signed in as ${who} with ${(body.providers ?? []).join(' and ') || 'no linked provider'}.`, body);
  } else if (res.status === 401) {
    show('Not signed in.');
  } else {
    show(`The API answered HTTP ${res.status}.`, body);
  }
}

async function signIn(provider) {
  show(`Opening ${provider}…`);
  const res = await fetch('/api/auth/sign-in/social', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ provider, callbackURL: '/', errorCallbackURL: '/' }),
  });
  const body = await readJson(res);
  if (res.ok && typeof body.url === 'string' && new URL(body.url).protocol === 'https:') {
    location.assign(body.url);
    return;
  }
  show(`Sign-in with ${provider} failed (HTTP ${res.status}).`, body);
}

async function signOut() {
  await fetch('/api/auth/sign-out', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  await refresh();
}

const fail = (error) => show(`Could not reach the API: ${error.message}`);
byId('google').addEventListener('click', () => signIn('google').catch(fail));
byId('github').addEventListener('click', () => signIn('github').catch(fail));
signOutButton.addEventListener('click', () => signOut().catch(fail));

// Better Auth sends OAuth failures back to errorCallbackURL as ?error=<code> (for example access_denied).
const providerError = new URLSearchParams(location.search).get('error');
refresh()
  .then(() => {
    if (providerError) status.textContent = `Sign-in failed: ${providerError}. ${status.textContent}`;
  })
  .catch(fail);
