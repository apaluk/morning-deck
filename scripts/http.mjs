// GET with Basic auth, for the setup (the wizard and the setup page) to check a token and load lists.
/** Returns the JSON body or throws with the HTTP status. */
export async function basicGet(url, { user = '', password = '' } = {}) {
  const res = await fetch(url, {
    headers: { Authorization: 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64'), Accept: 'application/json' },
    redirect: 'manual',
    signal: AbortSignal.timeout(20000),
  });
  // Azure DevOps answers a bad token with a redirect or HTTP 203 and a login page.
  if (!res.ok || res.status === 203) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
