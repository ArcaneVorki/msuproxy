// Item name lookup for the Starforce Calculator.
// Reads names.json from the GitHub data branch; if the item isn't in it yet, asks msu.io
// for the name once, adds it to names.json, and returns it. Everyone's page then loads
// names.json straight from GitHub.
//
// Uses the same Vercel environment variables as prices.js (GITHUB_TOKEN, GITHUB_REPO, GITHUB_BRANCH).

const ALLOWED_ORIGINS = ['https://arcanevorki.github.io'];
const REPO = process.env.GITHUB_REPO || 'arcanevorki/starforce';
const BRANCH = process.env.GITHUB_BRANCH || 'price-data';
const TOKEN = process.env.GITHUB_TOKEN;

const gh = (path, opts = {}) => fetch('https://api.github.com' + path, {
  ...opts,
  headers: {
    Authorization: `Bearer ${TOKEN}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'msuproxy',
    ...(opts.headers || {}),
  },
});

async function readNames() {
  const r = await gh(`/repos/${REPO}/contents/names.json?ref=${encodeURIComponent(BRANCH)}`);
  if (!r.ok) return null;
  const j = await r.json();
  try { return { sha: j.sha, map: JSON.parse(Buffer.from(j.content, 'base64').toString('utf8')) || {} }; }
  catch { return null; }
}

async function ensureBranch() {
  const ref = await gh(`/repos/${REPO}/git/ref/heads/${encodeURIComponent(BRANCH)}`);
  if (ref.ok) return;
  const repo = await (await gh(`/repos/${REPO}`)).json();
  const base = await (await gh(`/repos/${REPO}/git/ref/heads/${repo.default_branch}`)).json();
  await gh(`/repos/${REPO}/git/refs`, {
    method: 'POST',
    body: JSON.stringify({ ref: `refs/heads/${BRANCH}`, sha: base.object.sha }),
  });
}

async function putNames(map, sha) {
  return gh(`/repos/${REPO}/contents/names.json`, {
    method: 'PUT',
    body: JSON.stringify({
      message: 'Update item names',
      content: Buffer.from(JSON.stringify(map, null, 1)).toString('base64'),
      branch: BRANCH,
      ...(sha ? { sha } : {}),
    }),
  });
}

// Add one name, retrying once if another request changed the file in the meantime.
async function saveName(id, name, stored) {
  await ensureBranch();
  let cur = stored;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await putNames({ ...((cur && cur.map) || {}), [id]: name }, cur && cur.sha);
    if (r.ok) return;
    cur = await readNames();
    if (cur && cur.map[id]) return; // someone else saved it
  }
}

export default async function handler(req, res) {
  const origin = req.headers.origin || '';
  res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const id = String(req.query.itemId || '');
  if (!/^\d{1,12}$/.test(id)) return res.status(400).json({ error: 'bad itemId' });

  let stored = null;
  if (TOKEN) {
    try { stored = await readNames(); } catch { /* fall through to msu.io */ }
    if (stored && typeof stored.map[id] === 'string' && stored.map[id]) {
      res.setHeader('X-Name-Source', 'github');
      return res.status(200).json({ itemId: id, itemName: stored.map[id] });
    }
  }

  // msu.io intermittently answers 403 to server requests, so retry within ~8s.
  const url = `https://msu.io/maplestoryn/api/msn/dynamicpricing/items/group/${id}`;
  const headers = {
    Accept: 'application/json, text/plain, */*',
    'Accept-Language': 'en-US,en;q=0.9',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
    Referer: `https://msu.io/maplestoryn/gamestatus/dynamicpricing/${id}`,
    Origin: 'https://msu.io',
    'Sec-Fetch-Dest': 'empty',
    'Sec-Fetch-Mode': 'cors',
    'Sec-Fetch-Site': 'same-origin',
  };
  const deadline = Date.now() + 8000;
  let name = null, lastErr = null, attempts = 0;
  while (!name && Date.now() < deadline && attempts < 6) {
    attempts++;
    try {
      const up = await fetch(url, { headers, signal: AbortSignal.timeout(Math.max(1000, Math.min(4000, deadline - Date.now()))) });
      if (up.ok) {
        const j = await up.json().catch(() => null);
        if (j && typeof j.itemName === 'string' && j.itemName.trim()) { name = j.itemName.trim().slice(0, 100); break; }
        lastErr = { status: 502, error: 'no itemName in response' };
      } else {
        lastErr = { status: up.status, error: 'msu.io returned ' + up.status };
        if (up.status === 404 || up.status === 400) break; // not a transient block
      }
    } catch (e) {
      lastErr = { status: 502, error: 'proxy error: ' + (e && e.message ? e.message : e) };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!name) return res.status(lastErr.status).json({ error: lastErr.error, attempts });

  if (TOKEN) { try { await saveName(id, name, stored); } catch { /* serving the name matters more */ } }
  res.setHeader('X-Name-Source', 'msu');
  return res.status(200).json({ itemId: id, itemName: name });
}
