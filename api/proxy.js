const ALLOWED_ORIGINS = ['https://arcanevorki.github.io'];
const ALLOWED_HOSTS = ['msu.io'];

export default async function handler(req, res) {
  const origin = req.headers.origin || '';
  res.setHeader('Access-Control-Allow-Origin', ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]);
  res.setHeader('Vary', 'Origin');
  res.setHeader('Access-Control-Allow-Methods', 'GET');
  res.setHeader('Access-Control-Allow-Headers', '*');
  if (req.method === 'OPTIONS') return res.status(204).end();

  let u;
  try { u = new URL(req.query.url || ''); } catch { return res.status(400).send('bad url'); }
  if (!ALLOWED_HOSTS.includes(u.hostname)) return res.status(403).send('host not allowed');

  const upstream = await fetch(u, {
    headers: {
      'Accept': 'application/json',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36',
      'Referer': 'https://msu.io/',
    },
  });
  const body = Buffer.from(await upstream.arrayBuffer());
  res.status(upstream.status);
  res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
  res.send(body);
}
