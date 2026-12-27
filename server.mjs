/**
 * VoltTW 跨平台零相依伺服器（Node.js 18+）
 * 提供靜態前端檔案與 TDX 綠色運輸充電樁 v1 OAuth2 即時代理。
 * 啟動：node server.mjs
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const ENV_PATH = path.join(__dirname, '.env');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function loadEnv() {
  const defaults = {
    TDX_CLIENT_ID: process.env.TDX_CLIENT_ID || '',
    TDX_CLIENT_SECRET: process.env.TDX_CLIENT_SECRET || '',
    PORT: process.env.PORT || '8787',
    TDX_CITIES: process.env.TDX_CITIES || 'Taipei,NewTaipei,Taoyuan,Hsinchu,HsinchuCounty,Taichung,Tainan,Kaohsiung,HualienCounty',
    TDX_INCLUDE_FREEWAY: process.env.TDX_INCLUDE_FREEWAY || 'true'
  };
  if (fs.existsSync(ENV_PATH)) {
    const lines = fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const idx = line.indexOf('=');
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      if (k) defaults[k] = v;
    }
  }
  return defaults;
}

const env = loadEnv();
const PORT = Number(env.PORT) || 8787;

const config = {
  clientId: env.TDX_CLIENT_ID,
  clientSecret: env.TDX_CLIENT_SECRET,
  cities: env.TDX_CITIES.split(',').map(s => s.trim()).filter(Boolean),
  includeFreeway: env.TDX_INCLUDE_FREEWAY !== 'false'
};

let tokenCache = { token: '', expiresAt: 0 };
let staticCache = { key: '', fetchedAt: 0, data: null };
let liveCache = { key: '', fetchedAt: 0, data: null };

const hasCredentials = () => Boolean(config.clientId && config.clientSecret);
const maskId = (id) => (!id ? '' : id.length <= 8 ? `${id.slice(0, 3)}***` : `${id.slice(0, 6)}...${id.slice(-4)}`);

function getConfigSnapshot() {
  return {
    ok: true,
    hasTdxCredentials: hasCredentials(),
    clientIdMasked: maskId(config.clientId),
    cities: [...config.cities],
    includeFreeway: config.includeFreeway,
    engine: 'node-esm'
  };
}

function saveEnvFile() {
  const lines = [
    '# VoltTW TDX 設定檔（由網頁設定介面自動儲存）',
    `TDX_CLIENT_ID=${config.clientId}`,
    `TDX_CLIENT_SECRET=${config.clientSecret}`,
    `PORT=${PORT}`,
    `TDX_CITIES=${config.cities.join(',')}`,
    `TDX_INCLUDE_FREEWAY=${config.includeFreeway}`
  ];
  fs.writeFileSync(ENV_PATH, lines.join('\n') + '\n', 'utf8');
}

async function acquireTdxToken() {
  if (!hasCredentials()) throw new Error('尚未填入 TDX Client ID 或 Client Secret');
  if (tokenCache.token && Date.now() < tokenCache.expiresAt - 60000) {
    return { token: tokenCache.token, expiresIn: Math.floor((tokenCache.expiresAt - Date.now()) / 1000) };
  }
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: config.clientId,
    client_secret: config.clientSecret
  });
  const res = await fetch('https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text}`);
  const data = JSON.parse(text);
  if (!data.access_token) throw new Error('TDX 未回傳 access_token');
  const exp = Number(data.expires_in) || 86400;
  tokenCache = { token: data.access_token, expiresAt: Date.now() + exp * 1000 };
  return { token: data.access_token, expiresIn: exp };
}

async function fetchTdxList(urls, token, cityTag, isFreeway, errors) {
  let lastErr = '';
  for (const url of urls) {
    try {
      const res = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
      });
      if (!res.ok) {
        lastErr = `HTTP ${res.status}`;
        continue;
      }
      const parsed = await res.json();
      let items = Array.isArray(parsed) ? parsed : [];
      if (!Array.isArray(parsed) && parsed && typeof parsed === 'object') {
        const firstArr = Object.values(parsed).find(v => Array.isArray(v));
        if (firstArr) items = firstArr;
      }
      return items.map(item => ({ ...item, _sourceCity: cityTag, _isFreeway: isFreeway }));
    } catch (err) {
      lastErr = err.message;
    }
  }
  if (lastErr) errors.push(`${isFreeway ? 'Freeway' : cityTag}: ${lastErr}`);
  return [];
}

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 1048576) reject(new Error('Body too large'));
    });
    req.on('end', () => resolve(raw));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const urlObj = new URL(req.url, `http://localhost:${PORT}`);
  const pathname = decodeURIComponent(urlObj.pathname);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end();
    return;
  }

  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, {
      ok: true,
      engine: 'node-esm',
      port: PORT,
      hasTdxCredentials: hasCredentials(),
      timestamp: new Date().toISOString()
    });
  }

  if (pathname === '/api/config' && req.method === 'GET') {
    return sendJson(res, 200, getConfigSnapshot());
  }

  if (pathname === '/api/config' && req.method === 'POST') {
    try {
      const body = JSON.parse((await readBody(req)) || '{}');
      if (body.clearCredentials) {
        config.clientId = '';
        config.clientSecret = '';
      } else {
        if (typeof body.clientId === 'string') config.clientId = body.clientId.trim();
        if (typeof body.clientSecret === 'string' && body.clientSecret.trim()) {
          config.clientSecret = body.clientSecret.trim();
        }
      }
      if (Array.isArray(body.cities) && body.cities.length > 0) {
        config.cities = body.cities.map(s => String(s).trim()).filter(Boolean);
      }
      if (typeof body.includeFreeway === 'boolean') {
        config.includeFreeway = body.includeFreeway;
      }
      if (body.persist) saveEnvFile();

      tokenCache = { token: '', expiresAt: 0 };
      staticCache = { key: '', fetchedAt: 0, data: null };
      liveCache = { key: '', fetchedAt: 0, data: null };

      let tokenOk = false;
      let message = body.clearCredentials ? '已清除 TDX 金鑰並切換回展示模式' : '設定已更新';
      if (!body.clearCredentials && body.testConnection !== false && hasCredentials()) {
        try {
          await acquireTdxToken();
          tokenOk = true;
          message = 'TDX OAuth2 驗證成功！已可讀取全台即時充電槍狀態。';
        } catch (err) {
          message = `TDX 驗證失敗：${err.message}`;
        }
      }
      return sendJson(res, 200, { ok: true, tokenOk, message, config: getConfigSnapshot() });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (pathname === '/api/tdx/test' && req.method === 'GET') {
    try {
      const { expiresIn } = await acquireTdxToken();
      return sendJson(res, 200, { ok: true, expiresIn, message: 'TDX 連線與金鑰驗證正常' });
    } catch (err) {
      return sendJson(res, 400, { ok: false, message: err.message });
    }
  }

  if (pathname === '/api/tdx/stations' && req.method === 'GET') {
    if (!hasCredentials()) {
      return sendJson(res, 200, { ok: false, mode: 'demo', error: '尚未設定 TDX Client ID / Client Secret' });
    }
    try {
      const { token } = await acquireTdxToken();
      const cities = urlObj.searchParams.get('cities')
        ? urlObj.searchParams.get('cities').split(',').map(s => s.trim()).filter(Boolean)
        : config.cities;
      const includeFreeway = urlObj.searchParams.has('freeway')
        ? urlObj.searchParams.get('freeway') === 'true'
        : config.includeFreeway;
      const force = urlObj.searchParams.get('refresh') === '1';
      const key = `${cities.join(',')}|${includeFreeway}`;
      const errors = [];

      let stBundle = (!force && staticCache.data && staticCache.key === key && Date.now() - staticCache.fetchedAt < 600000)
        ? staticCache.data
        : null;

      if (!stBundle) {
        const stations = [];
        const connectors = [];
        const chargingRates = [];
        for (const city of cities) {
          const c = encodeURIComponent(city);
          const [st, cn, rt] = await Promise.all([
            fetchTdxList([
              `https://tdx.transportdata.tw/api/basic/v1/EV/Station/City/${c}?$format=JSON`,
              `https://tdx.transportdata.tw/api/basic/v1/EV/City/${c}/Station?$format=JSON`
            ], token, city, false, errors),
            fetchTdxList([
              `https://tdx.transportdata.tw/api/basic/v1/EV/Connector/City/${c}?$format=JSON`,
              `https://tdx.transportdata.tw/api/basic/v1/EV/City/${c}/Connector?$format=JSON`
            ], token, city, false, errors),
            fetchTdxList([
              `https://tdx.transportdata.tw/api/basic/v1/EV/ChargingRate/City/${c}?$format=JSON`
            ], token, city, false, errors)
          ]);
          stations.push(...st);
          connectors.push(...cn);
          chargingRates.push(...rt);
        }
        if (includeFreeway) {
          const [st, cn, rt] = await Promise.all([
            fetchTdxList([
              'https://tdx.transportdata.tw/api/basic/v1/EV/Station/Freeway?$format=JSON',
              'https://tdx.transportdata.tw/api/basic/v1/EV/Freeway/Station?$format=JSON'
            ], token, 'Freeway', true, errors),
            fetchTdxList([
              'https://tdx.transportdata.tw/api/basic/v1/EV/Connector/Freeway?$format=JSON',
              'https://tdx.transportdata.tw/api/basic/v1/EV/Freeway/Connector?$format=JSON'
            ], token, 'Freeway', true, errors),
            fetchTdxList([
              'https://tdx.transportdata.tw/api/basic/v1/EV/ChargingRate/Freeway?$format=JSON'
            ], token, 'Freeway', true, errors)
          ]);
          stations.push(...st);
          connectors.push(...cn);
          chargingRates.push(...rt);
        }
        stBundle = { stations, connectors, chargingRates };
        staticCache = { key, fetchedAt: Date.now(), data: stBundle };
      }

      let liveStatuses = (!force && liveCache.data && liveCache.key === key && Date.now() - liveCache.fetchedAt < 45000)
        ? liveCache.data
        : null;

      if (!liveStatuses) {
        liveStatuses = [];
        for (const city of cities) {
          const c = encodeURIComponent(city);
          const rows = await fetchTdxList([
            `https://tdx.transportdata.tw/api/basic/v1/EV/ConnectorLiveStatus/City/${c}?$format=JSON`,
            `https://tdx.transportdata.tw/api/basic/v1/EV/City/${c}/ConnectorLiveStatus?$format=JSON`
          ], token, city, false, errors);
          liveStatuses.push(...rows);
        }
        if (includeFreeway) {
          const rows = await fetchTdxList([
            'https://tdx.transportdata.tw/api/basic/v1/EV/ConnectorLiveStatus/Freeway?$format=JSON',
            'https://tdx.transportdata.tw/api/basic/v1/EV/Freeway/ConnectorLiveStatus?$format=JSON'
          ], token, 'Freeway', true, errors);
          liveStatuses.push(...rows);
        }
        liveCache = { key, fetchedAt: Date.now(), data: liveStatuses };
      }

      return sendJson(res, 200, {
        ok: true,
        mode: 'tdx',
        fetchedAt: new Date().toISOString(),
        stats: {
          stationsRaw: stBundle.stations.length,
          connectorsRaw: stBundle.connectors.length,
          liveStatusRaw: liveStatuses.length,
          ratesRaw: stBundle.chargingRates.length
        },
        ...stBundle,
        liveStatuses,
        errors
      });
    } catch (err) {
      return sendJson(res, 502, { ok: false, mode: 'error', error: err.message });
    }
  }

  // Static files
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const fullPath = path.resolve(PUBLIC_DIR, rel);
  if (!fullPath.startsWith(PUBLIC_DIR) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
    return sendJson(res, 404, { ok: false, error: '檔案不存在' });
  }
  const ext = path.extname(fullPath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache'
  });
  fs.createReadStream(fullPath).pipe(res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`VoltTW 伺服器已啟動：http://localhost:${PORT}/`);
});
