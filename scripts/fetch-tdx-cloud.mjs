/**
 * VoltTW 100% 雲端 TDX 即時抓取腳本（供 GitHub Actions 定時執行）
 * - 零外部相依（Node.js 20+ 內建 fetch）
 * - 自動遵守 TDX 免費基礎會員 5 次/分頻率限制（內建節流與 429 重試）
 * - 靜態站點與槍頭資料快取 24 小時，每次定時更新優先抓取即時槍況（ConnectorLiveStatus）
 * - 輸出輕量化的 docs/data/tdx-live.json 供 GitHub Pages 同源讀取（零 CORS 問題）
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeTdxBundle } from '../docs/js/tdx-normalizer.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const OUT_FILE = path.join(ROOT, 'docs', 'data', 'tdx-live.json');
const CACHE_DIR = path.join(ROOT, '.tdx-cache');
const STATIC_CACHE_FILE = path.join(CACHE_DIR, 'static-bundle.json');

const CLIENT_ID = (process.env.TDX_CLIENT_ID || '').trim();
const CLIENT_SECRET = (process.env.TDX_CLIENT_SECRET || '').trim();
const CITIES = (process.env.TDX_CITIES || 'Taipei,NewTaipei,Taoyuan,Taichung,Tainan,Kaohsiung')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);
const INCLUDE_FREEWAY = process.env.TDX_INCLUDE_FREEWAY !== 'false';
// TDX 免費基礎會員限 5 次/分（每 12.5 秒 1 次）；若升級銅級會員可設 TDX_PACE_MS=500
const PACE_MS = Math.max(250, Number(process.env.TDX_PACE_MS || 12500));
const STATIC_TTL_MS = 24 * 60 * 60 * 1000;

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let lastRequestAt = 0;

async function pacedFetch(url, options = {}, retries = 2) {
  const elapsed = Date.now() - lastRequestAt;
  if (lastRequestAt > 0 && elapsed < PACE_MS) {
    await sleep(PACE_MS - elapsed);
  }
  lastRequestAt = Date.now();

  const res = await fetch(url, options);
  if (res.status === 429 && retries > 0) {
    const retrySec = Number(res.headers.get('retry-after')) || 15;
    console.log(`收到 429 限流，等待 ${retrySec} 秒後重試...`);
    await sleep(retrySec * 1000);
    return pacedFetch(url, options, retries - 1);
  }
  return res;
}

async function acquireToken() {
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET
  });
  const res = await fetch('https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`TDX OAuth2 驗證失敗 (HTTP ${res.status})`);
  }
  const json = JSON.parse(text);
  if (!json.access_token) throw new Error('TDX 未回傳 access_token');
  return json.access_token;
}

async function fetchTdxList(urls, token, cityTag, isFreeway, errors) {
  let lastErr = '';
  for (const url of urls) {
    try {
      const res = await pacedFetch(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json'
        }
      });
      if (!res.ok) {
        lastErr = `HTTP ${res.status}`;
        if (res.status === 404) continue;
        break;
      }
      const parsed = await res.json();
      let items = Array.isArray(parsed) ? parsed : [];
      if (!Array.isArray(parsed) && parsed && typeof parsed === 'object') {
        const arr = Object.values(parsed).find(v => Array.isArray(v));
        if (arr) items = arr;
      }
      return items.map(item => ({ ...item, _sourceCity: cityTag, _isFreeway: isFreeway }));
    } catch (err) {
      lastErr = err.message;
    }
  }
  if (lastErr) {
    errors.push(`${isFreeway ? 'Freeway' : cityTag}: ${lastErr}`);
  }
  return [];
}

function writeOutput(payload) {
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(payload), 'utf8');
}

function loadStaticCache() {
  try {
    if (!fs.existsSync(STATIC_CACHE_FILE)) return null;
    const data = JSON.parse(fs.readFileSync(STATIC_CACHE_FILE, 'utf8'));
    const key = `${CITIES.join(',')}|${INCLUDE_FREEWAY}`;
    if (data.key === key && Date.now() - data.cachedAt < STATIC_TTL_MS && Array.isArray(data.stations) && data.stations.length > 0) {
      return data;
    }
  } catch {}
  return null;
}

function saveStaticCache(bundle) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(STATIC_CACHE_FILE, JSON.stringify({
    key: `${CITIES.join(',')}|${INCLUDE_FREEWAY}`,
    cachedAt: Date.now(),
    ...bundle
  }), 'utf8');
}

async function main() {
  if (!CLIENT_ID || !CLIENT_SECRET) {
    console.log('尚未設定 GitHub Secrets (TDX_CLIENT_ID / TDX_CLIENT_SECRET)，輸出待機狀態檔。');
    writeOutput({
      ok: false,
      mode: 'awaiting_secrets',
      fetchedAt: new Date().toISOString(),
      message: '尚未在 GitHub Secrets 設定 TDX_CLIENT_ID 與 TDX_CLIENT_SECRET',
      cities: CITIES,
      includeFreeway: INCLUDE_FREEWAY,
      stations: []
    });
    return;
  }

  console.log(`開始雲端同步 TDX 資料（城市：${CITIES.join(', ')}｜國道：${INCLUDE_FREEWAY}｜節流：${PACE_MS}ms）`);
  const errors = [];

  try {
    const token = await acquireToken();
    console.log('TDX OAuth2 驗證成功');

    // 1. 靜態站點與槍頭資料（24 小時快取，節省 TDX 免費額度）
    let staticBundle = loadStaticCache();
    if (staticBundle) {
      console.log(`命中 24 小時靜態快取（站點 ${staticBundle.stations.length} 筆）`);
    } else {
      console.log('更新靜態站點、槍頭與費率資料...');
      const stations = [];
      const connectors = [];
      const chargingRates = [];

      if (INCLUDE_FREEWAY) {
        stations.push(...await fetchTdxList([
          'https://tdx.transportdata.tw/api/basic/v1/EV/Station/Freeway?$format=JSON',
          'https://tdx.transportdata.tw/api/basic/v1/EV/Freeway/Station?$format=JSON'
        ], token, 'Freeway', true, errors));
        connectors.push(...await fetchTdxList([
          'https://tdx.transportdata.tw/api/basic/v1/EV/Connector/Freeway?$format=JSON',
          'https://tdx.transportdata.tw/api/basic/v1/EV/Freeway/Connector?$format=JSON'
        ], token, 'Freeway', true, errors));
        chargingRates.push(...await fetchTdxList([
          'https://tdx.transportdata.tw/api/basic/v1/EV/ChargingRate/Freeway?$format=JSON'
        ], token, 'Freeway', true, errors));
      }

      for (const city of CITIES) {
        const c = encodeURIComponent(city);
        stations.push(...await fetchTdxList([
          `https://tdx.transportdata.tw/api/basic/v1/EV/Station/City/${c}?$format=JSON`,
          `https://tdx.transportdata.tw/api/basic/v1/EV/City/${c}/Station?$format=JSON`
        ], token, city, false, errors));
        connectors.push(...await fetchTdxList([
          `https://tdx.transportdata.tw/api/basic/v1/EV/Connector/City/${c}?$format=JSON`,
          `https://tdx.transportdata.tw/api/basic/v1/EV/City/${c}/Connector?$format=JSON`
        ], token, city, false, errors));
        chargingRates.push(...await fetchTdxList([
          `https://tdx.transportdata.tw/api/basic/v1/EV/ChargingRate/City/${c}?$format=JSON`
        ], token, city, false, errors));
      }

      staticBundle = { stations, connectors, chargingRates };
      if (stations.length > 0) saveStaticCache(staticBundle);
    }

    // 2. 即時充電槍狀態（每次定時更新抓取）
    console.log('抓取即時充電槍空位狀態...');
    const liveStatuses = [];
    if (INCLUDE_FREEWAY) {
      liveStatuses.push(...await fetchTdxList([
        'https://tdx.transportdata.tw/api/basic/v1/EV/ConnectorLiveStatus/Freeway?$format=JSON',
        'https://tdx.transportdata.tw/api/basic/v1/EV/Freeway/ConnectorLiveStatus?$format=JSON'
      ], token, 'Freeway', true, errors));
    }
    for (const city of CITIES) {
      const c = encodeURIComponent(city);
      liveStatuses.push(...await fetchTdxList([
        `https://tdx.transportdata.tw/api/basic/v1/EV/ConnectorLiveStatus/City/${c}?$format=JSON`,
        `https://tdx.transportdata.tw/api/basic/v1/EV/City/${c}/ConnectorLiveStatus?$format=JSON`
      ], token, city, false, errors));
    }

    const normalized = normalizeTdxBundle({
      stations: staticBundle.stations,
      connectors: staticBundle.connectors,
      liveStatuses,
      chargingRates: staticBundle.chargingRates
    });

    console.log(`標準化完成：共 ${normalized.length} 座 Tesla 可用站點（原始即時槍況 ${liveStatuses.length} 筆）`);

    writeOutput({
      ok: normalized.length > 0,
      mode: 'tdx-cloud',
      fetchedAt: new Date().toISOString(),
      cities: CITIES,
      includeFreeway: INCLUDE_FREEWAY,
      stats: {
        stationsRaw: staticBundle.stations.length,
        connectorsRaw: staticBundle.connectors.length,
        liveStatusRaw: liveStatuses.length,
        ratesRaw: staticBundle.chargingRates.length,
        teslaStations: normalized.length
      },
      stations: normalized,
      errors: errors.slice(0, 10)
    });
  } catch (err) {
    console.error('雲端抓取 TDX 失敗：', err.message);
    writeOutput({
      ok: false,
      mode: 'cloud_error',
      fetchedAt: new Date().toISOString(),
      message: err.message,
      cities: CITIES,
      includeFreeway: INCLUDE_FREEWAY,
      stations: []
    });
  }
}

main();
