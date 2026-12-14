// Shared price store for the Starforce Calculator.
// Flow: read prices/<itemId>.json from a GitHub branch -> if still current, return it;
// otherwise fetch msu.io once, commit the result to GitHub, and return it. After one
// person's lookup, everyone else reads the saved file and never triggers a msu.io call.
//
// Vercel environment variables:
//   GITHUB_TOKEN   fine-grained token, Contents: Read and write, on the data repo only
//   GITHUB_REPO    e.g. arcanevorki/starforce        (default below)
//   GITHUB_BRANCH  data branch, auto-created          (default: price-data)

const ALLOWED_ORIGINS = ['https://arcanevorki.github.io'];
const REPO = process.env.GITHUB_REPO || 'arcanevorki/starforce';
const BRANCH = process.env.GITHUB_BRANCH || 'price-data';
const TOKEN = process.env.GITHUB_TOKEN;

// Premium updates: Dec 24 2026 00:00 UTC, then every 14 days.
const ANCHOR_MS = Date.UTC(2026, 11, 24);
const PERIOD_MS = 14 * 24 * 3600 * 1000;
const lastBoundary = (now) => ANCHOR_MS + Math.floor((now - ANCHOR_MS) / PERIOD_MS) * PERIOD_MS;
const isFresh = (d, now) => Date.parse(d && d.latestUpdatedAt) >= lastBoundary(now);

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

async function readStored(id) {
  const r = await gh(`/repos/${REPO}/contents/prices/${id}.json?ref=${encodeURIComponent(BRANCH)}`);
  if (!r.ok) return null;
  const j = await r.json();
  try { return { sha: j.sha, data: JSON.parse(Buffer.from(j.content, 'base64').toString('utf8')) }; }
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

async function writeStored(id, data, sha) {
  await ensureBranch();
  await gh(`/repos/${REPO}/contents/prices/${id}.json`, {
    method: 'PUT',
    body: JSON.stringify({
      message: `Update starforce prices for item ${id}`,
      content: Buffer.from(JSON.stringify(data)).toString('base64'),
      branch: BRANCH,
      ...(sha ? { sha } : {}),
    }),
  });
}

export default async function handler(req, res) {
  const origin = req.headers.origin || '';
  res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const id = String(req.query.itemId || '');
  if (!/^\d{1,12}$/.test(id)) return res.status(400).json({ error: 'bad itemId' });
  const force = req.query.force === '1';
  const now = Date.now();

  let stored = null;
  if (TOKEN) {
    try { stored = await readStored(id); } catch { /* fall through to live fetch */ }
    if (stored && !force && isFresh(stored.data, now)) {
      res.setHeader('X-Price-Source', 'github');
      return res.status(200).json(stored.data);
    }
  }

  let full;
  try {
    const up = await fetch(
      `https://msu.io/maplestoryn/api/msn/dynamicpricing/enhance-price/latest?itemId=${id}&period=0`,
      {
        headers: {
          Accept: 'application/json, text/plain, */*',
          'Accept-Language': 'en-US,en;q=0.9',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
          Referer: `https://msu.io/maplestoryn/gamestatus/dynamicpricing/${id}`,
          Origin: 'https://msu.io',
          'Sec-Fetch-Dest': 'empty',
          'Sec-Fetch-Mode': 'cors',
          'Sec-Fetch-Site': 'same-origin',
        },
        signal: AbortSignal.timeout(8000),
      }
    );
    if (!up.ok) {
      const snippet = (await up.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
      return res.status(up.status).json({ error: 'msu.io returned ' + up.status, snippet });
    }
    full = await up.json();
  } catch (e) {
    return res.status(502).json({ error: 'proxy error: ' + (e && e.message ? e.message : e) });
  }
  if (!Array.isArray(full.starForce) || !full.starForce.length) {
    return res.status(502).json({ error: 'no starForce prices in response' });
  }

  const data = {
    itemId: id,
    latestUpdatedAt: full.latestUpdatedAt || null,
    nextPremiumUpdateAt: full.nextPremiumUpdateAt || null,
    starForce: full.starForce.map((r) => ({ itemUpgrade: r.itemUpgrade, closePrice: r.closePrice })),
  };

  // Only commit when something actually changed, so repeat checks never create commits.
  if (TOKEN) {
    const changed = !stored
      || stored.data.latestUpdatedAt !== data.latestUpdatedAt
      || JSON.stringify(stored.data.starForce) !== JSON.stringify(data.starForce);
    if (changed) { try { await writeStored(id, data, stored && stored.sha); } catch { /* serving the data matters more */ } }
  }
  res.setHeader('X-Price-Source', 'msu');
  return res.status(200).json(data);
}
