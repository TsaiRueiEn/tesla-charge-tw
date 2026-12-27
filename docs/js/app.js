import {
  BRANDS,
  MAJOR_BRAND_IDS,
  TESLA_MODELS,
  getTaiwanTimeParts,
  getGridPeriodSummary,
  evaluateBrandRate,
  get24HourTimeline,
  buildPresetTime,
  formatDuration,
  round1
} from './tariffs.js';

import { REGIONS, SEED_STATIONS, buildDemoAvailability } from './seed-stations.js';
import { CITY_TO_REGION, normalizeTdxBundle } from './tdx-normalizer.js';

const TDX_CITY_OPTIONS = Object.entries(CITY_TO_REGION).map(([code, meta]) => ({
  code,
  zh: meta.zh
}));

const state = {
  theme: localStorage.getItem('volttw-theme') || 'dark',
  mode: 'demo', // 'demo' | 'tdx' | 'tdx-cloud'
  serverAvailable: false,
  cloudStatus: null,
  tdxConfig: {
    hasTdxCredentials: false,
    clientIdMasked: '',
    cities: ['Taipei', 'NewTaipei', 'Taoyuan', 'Hsinchu', 'HsinchuCounty', 'Taichung', 'Tainan', 'Kaohsiung', 'HualienCounty'],
    includeFreeway: true
  },
  tdxRawStats: null,
  lastFetchedAt: null,
  tdxStations: [],

  // Filters & view state
  timePreset: 'live',
  tier: 'member', // 'guest' | 'member' | 'subscription'
  selectedBrand: 'all',
  region: 'all',
  connector: 'all',
  sort: 'cheapest',
  onlyAvailable: false,
  onlyMajorBrands: false,
  basemap: 'nlsc', // 'nlsc' | 'osm' | 'sat'
  search: '',
  view: 'split',
  selectedStationId: null,
  userLocation: null, // { lat, lng }

  // Calculator state
  calcExpanded: window.innerWidth >= 768,
  calcMode: 'soc', // 'soc' | 'kwh'
  modelId: 'my-lr',
  socFrom: 20,
  socTo: 80,
  directKwh: 45,
  includeLoss: true
};

// Leaflet references
let map = null;
let tileLayer = null;
let markersLayer = null;
const markerMap = new Map();

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getEffectiveDate() {
  return buildPresetTime(state.timePreset);
}

function getComputedKwh() {
  let baseKwh;
  if (state.calcMode === 'kwh') {
    baseKwh = Math.max(1, Number(state.directKwh) || 40);
  } else {
    const model = TESLA_MODELS.find(m => m.id === state.modelId) || TESLA_MODELS[3];
    const deltaPct = Math.max(5, state.socTo - state.socFrom);
    baseKwh = (model.capacityKwh * deltaPct) / 100;
  }
  const finalKwh = state.includeLoss ? baseKwh * 1.08 : baseKwh;
  return round1(finalKwh);
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getBaseStations() {
  const now = getEffectiveDate();

  if ((state.mode === 'tdx' || state.mode === 'tdx-cloud') && state.tdxStations.length > 0) {
    // 若 TDX 已載入，保留所有 TDX 站點，並補充 TDX 沒回傳的 Tesla 超充參考站（誠實標示請見 Tesla App）
    const existingTesla = state.tdxStations.filter(s => s.brandId === 'tesla');
    const merged = [...state.tdxStations];
    for (const seed of SEED_STATIONS) {
      if (seed.brandId !== 'tesla') continue;
      const nearby = existingTesla.some(t => haversineKm(t.lat, t.lng, seed.lat, seed.lng) < 0.8);
      if (!nearby) {
        merged.push({
          ...seed,
          availability: {
            available: null,
            charging: null,
            faulted: null,
            total: seed.totalStalls,
            source: 'app_only',
            sourceLabel: '請見 Tesla App',
            updatedAt: null
          }
        });
      }
    }
    return merged;
  }

  return SEED_STATIONS.map(st => ({
    ...st,
    availability: buildDemoAvailability(st, now)
  }));
}

function getEnrichedStations() {
  const now = getEffectiveDate();
  const kwh = getComputedKwh();
  const base = getBaseStations();

  return base.map(st => {
    const rate = evaluateBrandRate(st.brandId, now, state.tier, st);
    const estCost = Math.round(rate.price * kwh);
    const distKm = state.userLocation
      ? round1(haversineKm(state.userLocation.lat, state.userLocation.lng, st.lat, st.lng))
      : null;
    return {
      ...st,
      brand: BRANDS[st.brandId] || BRANDS.other,
      rate,
      estCost,
      distKm
    };
  });
}

function getFilteredAndSortedStations(allEnriched) {
  const q = state.search.trim().toLowerCase();

  let list = allEnriched.filter(st => {
    if (state.selectedBrand !== 'all' && st.brandId !== state.selectedBrand) return false;
    if (state.onlyMajorBrands && !MAJOR_BRAND_IDS.includes(st.brandId)) return false;
    if (state.region !== 'all') {
      if (state.region === 'freeway' && !st.isFreeway) return false;
      if (state.region !== 'freeway' && st.region !== state.region) return false;
    }
    if (state.connector !== 'all') {
      const hasConn = st.connectors.some(c => c.type.toUpperCase() === state.connector);
      if (!hasConn) return false;
    }
    if (state.onlyAvailable) {
      if (st.availability.available === null || st.availability.available <= 0) return false;
    }
    if (q) {
      const hay = `${st.name} ${st.brand.name} ${st.city} ${st.address} ${(st.amenities || []).join(' ')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  list.sort((a, b) => {
    if (state.sort === 'cheapest') {
      if (a.rate.price !== b.rate.price) return a.rate.price - b.rate.price;
      return (b.availability.available ?? -1) - (a.availability.available ?? -1);
    }
    if (state.sort === 'available') {
      const avA = a.availability.available ?? -1;
      const avB = b.availability.available ?? -1;
      if (avA !== avB) return avB - avA;
      return a.rate.price - b.rate.price;
    }
    if (state.sort === 'totalCost') {
      if (a.estCost !== b.estCost) return a.estCost - b.estCost;
      return (b.availability.available ?? -1) - (a.availability.available ?? -1);
    }
    if (state.sort === 'power') {
      if (a.maxPowerKw !== b.maxPowerKw) return b.maxPowerKw - a.maxPowerKw;
      return a.rate.price - b.rate.price;
    }
    if (state.sort === 'distance') {
      const dA = a.distKm ?? 99999;
      const dB = b.distKm ?? 99999;
      if (dA !== dB) return dA - dB;
      return a.rate.price - b.rate.price;
    }
    return 0;
  });

  return list;
}

/* ==================== RENDERING ==================== */

function renderClockAndTelemetry() {
  const dt = getEffectiveDate();
  const tw = getTaiwanTimeParts(dt);
  const grid = getGridPeriodSummary(dt);

  const prefix = state.timePreset === 'live' ? `${tw.weekdayLabel} ` : `[模擬] ${tw.weekdayLabel} `;
  $('twClock').textContent = `${prefix}${tw.clockText}`;
  const badge = $('periodBadge');
  badge.textContent = grid.label;
  badge.className = `period-badge ${grid.badgeClass}`;
  $('countdownText').textContent = grid.nextTransitionText;
}

function renderModeBanner() {
  const dot = $('sourceDot');
  const txt = $('sourceStatusText');
  const banner = $('modeBanner');
  const pill = $('bannerPill');
  const msg = $('bannerMessage');
  const cta = $('bannerConnectBtn');

  if (state.mode === 'tdx' || state.mode === 'tdx-cloud') {
    const isCloud = state.mode === 'tdx-cloud';
    dot.className = 'status-dot dot-live';
    txt.textContent = isCloud ? 'TDX 雲端即時' : 'TDX 即時連線';
    banner.className = 'info-banner banner-live';
    pill.textContent = isCloud ? '☁️ 雲端真即時' : 'TDX 真即時';
    const timeStr = state.lastFetchedAt
      ? getTaiwanTimeParts(new Date(state.lastFetchedAt)).clockText
      : '--:--';
    const stats = state.tdxRawStats;
    msg.textContent = isCloud
      ? `全雲端自動同步交通部 TDX 即時槍況（上次更新 ${timeStr}｜每 15 分鐘自動更新｜全台 ${state.tdxStations.length} 座 Tesla 可用站點，原始槍況 ${stats?.liveStatusRaw ?? 0} 筆）。Tesla 超充無公開即時 API 時標示請見官方 App。`
      : `已連線交通部 TDX 綠色運輸 API（上次更新 ${timeStr}｜原始站點 ${stats?.stationsRaw ?? 0} 筆、即時槍況 ${stats?.liveStatusRaw ?? 0} 筆，已自動篩選 Tesla CCS2/TPC）。Tesla 超充無公開即時 API 時會標示請見官方 App。`;
    cta.textContent = isCloud ? '雲端同步狀態 ⚙' : '調整 TDX 範圍 ⚙';
  } else {
    dot.className = 'status-dot dot-demo';
    txt.textContent = '展示模式';
    banner.className = 'info-banner';
    pill.textContent = '展示模式';
    msg.textContent = state.serverAvailable
      ? '目前顯示全台 42 座真實熱門快充站與 2026 公開時間電價即時算價（空位為時段模擬）。填入免費 TDX API 金鑰即可切換全台即時充電槍空位。'
      : '目前為全雲端網頁版（已即時計算 7 大品牌尖離峰電價與花費試算；空位待填入 GitHub Secrets 金鑰後每 15 分鐘自動雲端同步 TDX 真即時空位）。';
    cta.textContent = state.serverAvailable ? '串接 TDX 真即時 →' : '☁️ 開啟雲端真即時 →';
  }
}

function renderBrandStrip(allEnriched) {
  const now = getEffectiveDate();
  const tierLabels = {
    guest: '一般／非會員價（部分品牌如 U-POWER 非會員採單一高價）',
    member: '免費會員價（多數車主透過各品牌 App 免費綁卡即享）',
    subscription: '月租訂閱／VIP 優惠價（如 EVOASIS 月付 $688 享指定站 75 折）'
  };
  $('tierExplainText').textContent = `目前顯示：${tierLabels[state.tier]}（點擊品牌卡片可篩選）`;

  const brandStats = MAJOR_BRAND_IDS.map(bid => {
    const rate = evaluateBrandRate(bid, now, state.tier);
    const stations = allEnriched.filter(s => s.brandId === bid);
    let availSum = 0;
    let totalSum = 0;
    let hasLiveCount = false;
    for (const s of stations) {
      totalSum += s.availability.total || 0;
      if (s.availability.available !== null) {
        availSum += s.availability.available;
        hasLiveCount = true;
      }
    }
    return {
      brand: BRANDS[bid],
      rate,
      stationCount: stations.length,
      availSum,
      totalSum,
      hasLiveCount
    };
  });

  const minPrice = Math.min(...brandStats.map(b => b.rate.price));

  $('brandCards').innerHTML = brandStats.map(item => {
    const isCheapest = item.rate.price <= minPrice + 0.01;
    const isActive = state.selectedBrand === item.brand.id;
    const stallText = item.hasLiveCount
      ? `<span class="brand-stalls-ok">${item.availSum}</span>/${item.totalSum} 槍空閒`
      : `${item.totalSum} 槍（見 App）`;

    return `
      <div class="brand-card ${isActive ? 'active' : ''}"
           style="--brand-color: ${item.brand.color}"
           data-brand-filter="${item.brand.id}"
           title="${escapeHtml(item.brand.fullName)} — 點擊篩選">
        <div class="brand-card-top">
          <div class="brand-name-wrap">
            <span class="brand-dot" style="background:${item.brand.color}"></span>
            <span>${escapeHtml(item.brand.name)}</span>
          </div>
          ${isCheapest ? '<span class="cheapest-badge">現在最省</span>' : ''}
        </div>
        <div class="brand-price-row">
          <span class="brand-price-num">$${item.rate.price.toFixed(1)}</span>
          <span class="brand-price-unit">元/度</span>
        </div>
        <div class="brand-meta-row">
          <span>${escapeHtml(item.rate.periodLabel.split(' ')[0])}</span>
          <span>${stallText}</span>
        </div>
      </div>
    `;
  }).join('');

  $('brandCards').querySelectorAll('[data-brand-filter]').forEach(el => {
    el.addEventListener('click', () => {
      const bid = el.getAttribute('data-brand-filter');
      state.selectedBrand = state.selectedBrand === bid ? 'all' : bid;
      renderAll();
    });
  });
}

function renderCalculator() {
  const now = getEffectiveDate();
  const kwh = getComputedKwh();

  $('socFromVal').textContent = `${state.socFrom}%`;
  $('socToVal').textContent = `${state.socTo}%`;
  $('computedKwhText').textContent = `${kwh.toFixed(1)} 度`;

  const rows = MAJOR_BRAND_IDS.map(bid => {
    const brand = BRANDS[bid];
    const rate = evaluateBrandRate(bid, now, state.tier);
    const totalCost = Math.round(rate.price * kwh);
    const offPeakCost = Math.round(rate.offPeakPrice * kwh);
    return { brand, rate, totalCost, offPeakCost };
  }).sort((a, b) => a.totalCost - b.totalCost);

  const cheapest = rows[0];
  const priciest = rows[rows.length - 1];
  const spreadSave = Math.max(0, priciest.totalCost - cheapest.totalCost);
  const bestOffPeak = Math.min(...rows.map(r => r.offPeakCost));
  const waitSave = Math.max(0, cheapest.totalCost - bestOffPeak);

  $('calcSummaryLine').textContent = `充 ${kwh.toFixed(1)} 度電：現在最省為 ${cheapest.brand.name}（約 NT$${cheapest.totalCost}），最貴約 NT$${priciest.totalCost}`;
  $('calcSavingChip').textContent = `選對品牌立省 NT$${spreadSave}`;

  $('calcOffpeakTip').textContent = waitSave > 15
    ? `💡 目前處於較高電價時段，若改在離峰充，最低僅需 NT$${bestOffPeak}（可再省 NT$${waitSave}）`
    : `✨ 現在正是省錢好時段！已接近各品牌最低離峰費率`;

  const maxCost = Math.max(...rows.map(r => r.totalCost), 1);

  $('calcBars').innerHTML = rows.map((row, idx) => {
    const pct = Math.max(18, Math.round((row.totalCost / maxCost) * 100));
    const diff = row.totalCost - cheapest.totalCost;
    const diffText = idx === 0 ? '🏆 最便宜' : `+NT$${diff}`;
    return `
      <div class="calc-bar-row" data-calc-brand="${row.brand.id}" title="點擊篩選 ${escapeHtml(row.brand.name)} 站點">
        <div class="calc-bar-brand">
          <span class="brand-dot" style="background:${row.brand.color}"></span>
          <span>${escapeHtml(row.brand.name)}</span>
        </div>
        <div class="calc-bar-track">
          <div class="calc-bar-fill" style="width:${pct}%; background:${row.brand.color}">
            $${row.rate.price.toFixed(1)}/度
          </div>
        </div>
        <div class="calc-bar-cost">
          NT$${row.totalCost}
          <span class="calc-bar-diff">${diffText}</span>
        </div>
      </div>
    `;
  }).join('');

  $('calcBars').querySelectorAll('[data-calc-brand]').forEach(el => {
    el.addEventListener('click', () => {
      const bid = el.getAttribute('data-calc-brand');
      state.selectedBrand = state.selectedBrand === bid ? 'all' : bid;
      renderAll();
    });
  });
}

function getAvailVisual(avail) {
  if (avail.available === null) {
    return {
      cls: 'avail-static',
      pinCls: 'pin-avail-static',
      text: `${avail.total} 槍 · ${avail.sourceLabel}`,
      short: `${avail.total}槍`
    };
  }
  if (avail.available === 0) {
    return {
      cls: 'avail-full',
      pinCls: 'pin-avail-full',
      text: `已滿位 (0/${avail.total} 槍)`,
      short: `0/${avail.total}`
    };
  }
  if (avail.available <= 2) {
    return {
      cls: 'avail-tight',
      pinCls: 'pin-avail-tight',
      text: `僅剩 ${avail.available}/${avail.total} 空位`,
      short: `${avail.available}/${avail.total}`
    };
  }
  return {
    cls: 'avail-good',
    pinCls: 'pin-avail-good',
    text: `空位 ${avail.available}/${avail.total} 槍`,
    short: `${avail.available}/${avail.total}`
  };
}

function renderStationList(filtered) {
  const kwh = getComputedKwh();
  $('resultCountText').textContent = `顯示 ${filtered.length} 座 Tesla 可用站點`;

  const hasFilters = state.selectedBrand !== 'all' || state.region !== 'all' ||
    state.connector !== 'all' || state.onlyAvailable || state.onlyMajorBrands || state.search.trim() !== '';
  $('resetFiltersBtn').classList.toggle('hidden', !hasFilters);

  if (filtered.length === 0) {
    $('stationList').innerHTML = `
      <div class="empty-state">
        <p style="font-size:1.1rem; font-weight:700; margin:0 0 6px;">找不到符合條件的充電站</p>
        <p style="margin:0; font-size:0.84rem;">請放寬地區、品牌、槍頭或「只看有空位」條件後再試。</p>
      </div>
    `;
    return;
  }

  $('stationList').innerHTML = filtered.map((st, idx) => {
    const av = getAvailVisual(st.availability);
    const isSel = state.selectedStationId === st.id;
    const navUrl = `https://www.google.com/maps/dir/?api=1&destination=${st.lat},${st.lng}`;
    const distTag = st.distKm !== null ? ` · 距 ${st.distKm} km` : '';
    const srcCls = st.availability.source === 'tdx' ? 'src-tdx' : '';
    const rankBadge = idx < 3
      ? `<span class="st-rank-pill">#${idx + 1} ${state.sort === 'available' ? '最多空位' : state.sort === 'power' ? '最快充' : state.sort === 'distance' ? '最近' : '最划算'}</span>`
      : '';

    return `
      <article class="station-card ${isSel ? 'selected' : ''}" data-station-id="${escapeHtml(st.id)}">
        <div class="st-top">
          <div class="st-title-col">
            <div class="st-badges">
              <span class="st-brand-pill" style="background:${st.brand.bgTint}; color:${st.brand.color}">${escapeHtml(st.brand.name)}</span>
              ${rankBadge}
              <span class="st-src-pill ${srcCls}">${escapeHtml(st.availability.sourceLabel)}</span>
            </div>
            <h3 class="st-name">${escapeHtml(st.name)}</h3>
            <p class="st-addr">${escapeHtml(st.address)}${distTag}</p>
          </div>
          <div class="st-price-box">
            <div class="st-price-val">$${st.rate.price.toFixed(1)}</div>
            <div class="st-price-sub">元/度 · ${escapeHtml(st.rate.periodLabel.split(' ')[0])}</div>
            <span class="st-trip-cost">${kwh.toFixed(0)}度 ≈ NT$${st.estCost}</span>
          </div>
        </div>

        <div class="st-mid">
          <span class="st-avail-pill ${av.cls}">● ${escapeHtml(av.text)}</span>
          <div class="st-connectors">
            ${st.connectors.map(c => {
              const kwText = (c.powerKw && c.powerKw > 5) ? ` ${c.powerKw}kW` : ' 快充';
              return `<span class="conn-chip">${escapeHtml(c.type)}${kwText} ×${c.total}</span>`;
            }).join('')}
          </div>
        </div>

        <div class="st-foot">
          <span>🅿 ${escapeHtml(st.parkingNote)}</span>
          <div class="st-actions">
            <button class="st-btn" data-detail-id="${escapeHtml(st.id)}">時段詳情</button>
            <a class="st-btn st-btn-nav" href="${navUrl}" target="_blank" rel="noopener" onclick="event.stopPropagation()">導航 ↗</a>
          </div>
        </div>
      </article>
    `;
  }).join('');

  $('stationList').querySelectorAll('.station-card').forEach(card => {
    card.addEventListener('click', () => {
      const sid = card.getAttribute('data-station-id');
      focusStation(sid, true);
    });
  });

  $('stationList').querySelectorAll('[data-detail-id]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const sid = btn.getAttribute('data-detail-id');
      const st = filtered.find(s => s.id === sid);
      if (st) openStationDetailModal(st);
    });
  });
}

/* ==================== LEAFLET MAP ==================== */

function initMap() {
  if (typeof window.L === 'undefined') return;
  map = L.map('map', { zoomControl: true }).setView([23.82, 120.96], 8);
  applyMapTiles();
  if (typeof L.markerClusterGroup === 'function') {
    markersLayer = L.markerClusterGroup({
      maxClusterRadius: 52,
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
      zoomToBoundsOnClick: true,
      iconCreateFunction: (cluster) => {
        const children = cluster.getAllChildMarkers();
        const count = children.length;
        const prices = children.map(m => m.options._price).filter(p => typeof p === 'number');
        const minPrice = prices.length ? Math.min(...prices) : null;
        const lgCls = count >= 20 ? 'cluster-lg' : '';
        return L.divIcon({
          className: 'ev-cluster-icon',
          html: `
            <div class="ev-cluster-bubble ${lgCls}">
              <span class="ev-cluster-count">${count}</span>
              ${minPrice !== null ? `<span class="ev-cluster-min">$${minPrice.toFixed(1)}起</span>` : ''}
            </div>
          `,
          iconSize: [0, 0],
          iconAnchor: [0, 0]
        });
      }
    }).addTo(map);
  } else {
    markersLayer = L.layerGroup().addTo(map);
  }
}

function applyMapTiles() {
  if (!map) return;
  if (tileLayer) map.removeLayer(tileLayer);

  if (state.basemap === 'sat') {
    tileLayer = L.tileLayer('https://wmts.nlsc.gov.tw/wmts/PHOTO2/default/GoogleMapsCompatible/{z}/{y}/{x}', {
      attribution: '&copy; 內政部國土測繪中心 (NLSC)',
      maxZoom: 19,
      minZoom: 6
    }).addTo(map);
  } else if (state.basemap === 'osm') {
    tileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
      className: 'map-tiles-invert'
    }).addTo(map);
  } else {
    // 預設：台灣國土測繪中心通用電子地圖（完全免費免 API Key、清晰繁體中文路名）
    tileLayer = L.tileLayer('https://wmts.nlsc.gov.tw/wmts/EMAP/default/GoogleMapsCompatible/{z}/{y}/{x}', {
      attribution: '&copy; 內政部國土測繪中心 (NLSC)',
      maxZoom: 19,
      minZoom: 6,
      className: 'map-tiles-invert'
    }).addTo(map);
  }
}

function renderMapMarkers(filtered) {
  if (!map || !markersLayer) return;
  markersLayer.clearLayers();
  markerMap.clear();

  const kwh = getComputedKwh();

  for (const st of filtered) {
    const av = getAvailVisual(st.availability);
    const isSel = state.selectedStationId === st.id;
    const icon = L.divIcon({
      className: 'custom-ev-marker',
      html: `
        <div class="ev-pin ${av.pinCls} ${isSel ? 'pin-selected' : ''}">
          <span class="ev-pin-dot" style="background:${st.brand.color}"></span>
          <span>$${st.rate.price.toFixed(1)} · ${av.short}</span>
        </div>
      `,
      iconSize: [0, 0],
      iconAnchor: [0, 0]
    });

    const navUrl = `https://www.google.com/maps/dir/?api=1&destination=${st.lat},${st.lng}`;
    const popupHtml = `
      <div class="popup-box">
        <span class="st-brand-pill" style="background:${st.brand.bgTint}; color:${st.brand.color}">${escapeHtml(st.brand.name)}</span>
        <span class="st-src-pill" style="margin-left:4px;">${escapeHtml(st.availability.sourceLabel)}</span>
        <h4>${escapeHtml(st.name)}</h4>
        <div style="font-size:0.74rem; color:var(--text-muted);">${escapeHtml(st.address)}</div>
        <div class="popup-grid">
          <div class="popup-stat">
            <span>當下電價</span>
            <strong>$${st.rate.price.toFixed(1)} / 度</strong>
          </div>
          <div class="popup-stat">
            <span>空位狀態</span>
            <strong>${escapeHtml(av.text)}</strong>
          </div>
          <div class="popup-stat">
            <span>充 ${kwh.toFixed(0)} 度預估</span>
            <strong>NT$${st.estCost}</strong>
          </div>
          <div class="popup-stat">
            <span>最高功率</span>
            <strong>${st.maxPowerKw && st.maxPowerKw > 5 ? `${st.maxPowerKw} kW` : 'DC 快充'}</strong>
          </div>
        </div>
        <div style="font-size:0.72rem; color:var(--text-muted);">🅿 ${escapeHtml(st.parkingNote)}</div>
        <div class="popup-actions">
          <a class="st-btn st-btn-nav" href="${navUrl}" target="_blank" rel="noopener" style="flex:1; justify-content:center;">Google Maps 導航 ↗</a>
          <button class="st-btn popup-detail-btn" type="button">24H 費率</button>
        </div>
      </div>
    `;

    const marker = L.marker([st.lat, st.lng], { icon, _price: st.rate.price })
      .bindPopup(popupHtml, { maxWidth: 310 })
      .addTo(markersLayer);

    marker.on('popupopen', (ev) => {
      const btn = ev.popup.getElement()?.querySelector('.popup-detail-btn');
      if (btn) btn.addEventListener('click', () => openStationDetailModal(st));
    });

    marker.on('click', () => {
      state.selectedStationId = st.id;
      highlightCard(st.id);
    });

    markerMap.set(st.id, { marker, station: st });
  }
}

function highlightCard(stationId) {
  document.querySelectorAll('.station-card').forEach(c => {
    const match = c.getAttribute('data-station-id') === stationId;
    c.classList.toggle('selected', match);
    if (match) c.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  });
}

function focusStation(stationId, panMap = false) {
  state.selectedStationId = stationId;
  highlightCard(stationId);
  const entry = markerMap.get(stationId);
  if (entry && map && panMap) {
    if (markersLayer && typeof markersLayer.zoomToShowLayer === 'function') {
      markersLayer.zoomToShowLayer(entry.marker, () => {
        map.setView([entry.station.lat, entry.station.lng], Math.max(map.getZoom(), 14), { animate: true });
        entry.marker.openPopup();
      });
    } else {
      map.setView([entry.station.lat, entry.station.lng], Math.max(map.getZoom(), 13), { animate: true });
      entry.marker.openPopup();
    }
  }
}

/* ==================== STATION DETAIL MODAL ==================== */

function openStationDetailModal(st) {
  const now = getEffectiveDate();
  const kwh = getComputedKwh();
  const av = getAvailVisual(st.availability);
  const timeline = get24HourTimeline(st.brandId, now, state.tier);
  const maxHrPrice = Math.max(...timeline.map(p => p.price), 15);
  const navUrl = `https://www.google.com/maps/dir/?api=1&destination=${st.lat},${st.lng}`;

  const badge = $('stModalBrand');
  badge.textContent = st.brand.fullName;
  badge.style.background = st.brand.bgTint;
  badge.style.color = st.brand.color;
  $('stationModalTitle').textContent = st.name;
  $('stModalAddress').textContent = `${st.address}（${st.lat.toFixed(4)}, ${st.lng.toFixed(4)}）`;

  const nextRateArrow = st.rate.nextRate < st.rate.price
    ? `↓ 降至 $${st.rate.nextRate.toFixed(1)}`
    : st.rate.nextRate > st.rate.price
      ? `↑ 調至 $${st.rate.nextRate.toFixed(1)}`
      : `維持 $${st.rate.nextRate.toFixed(1)}`;

  $('stationModalBody').innerHTML = `
    <div class="detail-kpi-grid">
      <div class="detail-kpi">
        <div class="lbl">當下每度電費率（${escapeHtml(st.rate.periodLabel)}）</div>
        <div class="val" style="color:${st.brand.color}">$${st.rate.price.toFixed(1)} <small style="font-size:0.75rem;color:var(--text-muted)">元/度</small></div>
      </div>
      <div class="detail-kpi">
        <div class="lbl">目前空位狀態（${escapeHtml(st.availability.sourceLabel)}）</div>
        <div class="val">${escapeHtml(av.text)}</div>
      </div>
      <div class="detail-kpi">
        <div class="lbl">充 ${kwh.toFixed(1)} 度預估費用</div>
        <div class="val" style="color:var(--accent)">NT$${st.estCost}</div>
      </div>
    </div>

    <div>
      <div style="font-size:0.78rem; font-weight:700; margin-bottom:7px;">三種會員身分當下電價比較</div>
      <div class="tier-matrix">
        <div class="tier-cell ${state.tier === 'guest' ? 'current-tier' : ''}">
          <small>一般／非會員</small>
          <strong>$${st.rate.allTiersNow.guest.toFixed(1)}/度</strong>
        </div>
        <div class="tier-cell ${state.tier === 'member' ? 'current-tier' : ''}">
          <small>免費會員</small>
          <strong>$${st.rate.allTiersNow.member.toFixed(1)}/度</strong>
        </div>
        <div class="tier-cell ${state.tier === 'subscription' ? 'current-tier' : ''}">
          <small>月租訂閱／VIP</small>
          <strong>$${st.rate.allTiersNow.subscription.toFixed(1)}/度</strong>
        </div>
      </div>
    </div>

    <div class="timeline-box">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px;">
        <strong style="font-size:0.82rem;">今日 24 小時時間電價分佈（${escapeHtml(st.rate.seasonLabel)}）</strong>
        <span style="font-size:0.74rem; color:var(--text-muted);">
          約 ${formatDuration(st.rate.nextChangeMins)} 後 ${nextRateArrow}
        </span>
      </div>
      <div class="timeline-bars">
        ${timeline.map(p => {
          const hPct = Math.max(20, Math.round((p.price / maxHrPrice) * 100));
          const cls = p.period === 'peak' ? 'tl-peak' : p.period === 'weekend' ? 'tl-weekend' : 'tl-offpeak';
          return `
            <div class="tl-col" title="${String(p.hour).padStart(2, '0')}:00 — $${p.price.toFixed(1)} 元/度">
              <div class="tl-bar ${cls} ${p.isCurrent ? 'tl-now' : ''}" style="height:${hPct}%"></div>
              <span class="tl-hr">${p.hour % 3 === 0 ? p.hour : ''}</span>
            </div>
          `;
        }).join('')}
      </div>
    </div>

    <div class="detail-notes">
      <div><strong>充電槍規格：</strong>${st.connectors.map(c => `${escapeHtml(c.type)}${c.powerKw && c.powerKw > 5 ? ` ${c.powerKw}kW` : ' 快充'} ×${c.total}槍`).join('、')}</div>
      <div><strong>停車費說明：</strong>${escapeHtml(st.parkingNote)}</div>
      ${st.tdxRateText ? `<div><strong>TDX 站點費率欄位：</strong>${escapeHtml(st.tdxRateText)}</div>` : ''}
      <div><strong>品牌計費規則：</strong>${escapeHtml(st.brand.billingRule)}</div>
      <div><strong>訂閱方案備註：</strong>${escapeHtml(st.brand.subscriptionNote)}</div>
      <div><strong>即時狀態說明：</strong>${escapeHtml(st.brand.liveDataNote)}</div>
    </div>

    <div class="modal-actions">
      <button class="btn-secondary" id="copyAddrBtn">複製地址</button>
      <a class="btn-secondary" href="${st.brand.appUrl}" target="_blank" rel="noopener" style="text-decoration:none;">品牌官網 ↗</a>
      <a class="btn-primary" href="${navUrl}" target="_blank" rel="noopener" style="text-decoration:none;">Google Maps 一鍵導航 ↗</a>
    </div>
  `;

  $('copyAddrBtn').addEventListener('click', () => {
    navigator.clipboard?.writeText(st.address).then(() => {
      $('copyAddrBtn').textContent = '已複製 ✓';
      setTimeout(() => { $('copyAddrBtn').textContent = '複製地址'; }, 1600);
    });
  });

  $('stationModalBackdrop').classList.remove('hidden');
}

/* ==================== SERVER / TDX INTEGRATION ==================== */

async function loadServerConfigAndData() {
  try {
    const res = await fetch('/api/config');
    if (!res.ok) throw new Error('no local server');
    const cfg = await res.json();
    if (!cfg || typeof cfg.hasTdxCredentials !== 'boolean') throw new Error('not proxy json');
    state.serverAvailable = true;
    state.tdxConfig = {
      hasTdxCredentials: Boolean(cfg.hasTdxCredentials),
      clientIdMasked: cfg.clientIdMasked || '',
      cities: Array.isArray(cfg.cities) && cfg.cities.length ? cfg.cities : state.tdxConfig.cities,
      includeFreeway: cfg.includeFreeway !== false
    };
    syncTdxModalInputs();

    if (state.tdxConfig.hasTdxCredentials) {
      await fetchLiveTdxStations(false);
    } else {
      state.mode = 'demo';
      renderAll();
    }
  } catch {
    state.serverAvailable = false;
    await fetchCloudTdxSnapshot();
  }
}

async function fetchCloudTdxSnapshot() {
  const refreshBtn = $('refreshDataBtn');
  if (refreshBtn) refreshBtn.textContent = '…';
  try {
    const res = await fetch(`./data/tdx-live.json?ts=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    state.cloudStatus = data;

    if (data.ok && Array.isArray(data.stations) && data.stations.length > 0) {
      state.tdxStations = data.stations;
      state.tdxRawStats = data.stats || null;
      state.lastFetchedAt = data.fetchedAt || new Date().toISOString();
      state.mode = 'tdx-cloud';
    } else {
      state.mode = 'demo';
    }
  } catch {
    state.cloudStatus = { ok: false, mode: 'awaiting_secrets', message: '尚未啟用雲端 TDX 資料同步' };
    state.mode = 'demo';
  } finally {
    if (refreshBtn) refreshBtn.textContent = '↻';
    syncTdxModalInputs();
    renderAll();
  }
}

async function fetchLiveTdxStations(forceRefresh = false) {
  if (!state.serverAvailable) return;
  const refreshBtn = $('refreshDataBtn');
  refreshBtn.textContent = '…';
  try {
    const qs = new URLSearchParams({
      cities: state.tdxConfig.cities.join(','),
      freeway: String(state.tdxConfig.includeFreeway),
      refresh: forceRefresh ? '1' : '0'
    });
    const res = await fetch(`/api/tdx/stations?${qs.toString()}`);
    const data = await res.json();
    if (!data.ok) {
      throw new Error(data.error || '無法取得 TDX 資料');
    }
    const normalized = normalizeTdxBundle(data);
    state.tdxRawStats = data.stats;
    state.lastFetchedAt = data.fetchedAt || new Date().toISOString();
    state.tdxStations = normalized;
    state.mode = 'tdx';
    renderAll();
    return { ok: true, count: normalized.length, errors: data.errors || [] };
  } catch (err) {
    console.warn('TDX fetch failed, staying on demo fallback:', err);
    state.mode = 'demo';
    renderAll();
    return { ok: false, error: err.message };
  } finally {
    refreshBtn.textContent = '↻';
  }
}

function syncTdxModalInputs() {
  const cloudPanel = $('tdxCloudPanel');
  const localPanel = $('tdxLocalPanel');
  if (cloudPanel && localPanel) {
    cloudPanel.classList.toggle('hidden', state.serverAvailable);
    localPanel.classList.toggle('hidden', !state.serverAvailable);

    const statusBox = $('tdxCloudStatusBox');
    if (!state.serverAvailable && statusBox) {
      const cs = state.cloudStatus;
      if (state.mode === 'tdx-cloud' && cs?.ok) {
        const t = cs.fetchedAt ? getTaiwanTimeParts(new Date(cs.fetchedAt)).clockText : '--:--';
        statusBox.className = 'tdx-feedback fb-ok';
        statusBox.textContent = `✅ 雲端 TDX 即時同步運作中！上次更新：${t}（共 ${cs.stats?.teslaStations ?? state.tdxStations.length} 座站點、即時槍況 ${cs.stats?.liveStatusRaw ?? 0} 筆，每 15 分鐘自動更新）`;
      } else if (cs?.mode === 'cloud_error') {
        statusBox.className = 'tdx-feedback fb-err';
        statusBox.textContent = `⚠️ 雲端上次抓取 TDX 失敗：${cs.message || '請確認 GitHub Secrets 中的 TDX 金鑰是否正確'}`;
      } else {
        statusBox.className = 'tdx-feedback fb-ok';
        statusBox.textContent = '☁️ 雲端排程已就緒！只要在 GitHub Secrets 填入你的 TDX Client ID 與 Secret，手機不需開電腦即可每 15 分鐘自動抓真即時空位。';
      }
    }
  }

  const idInput = $('tdxClientIdInput');
  if (state.tdxConfig.clientIdMasked && !idInput.value) {
    idInput.placeholder = `目前已設定：${state.tdxConfig.clientIdMasked}（如需更換請重新輸入）`;
  }
  $('tdxFreewayCheck').checked = state.tdxConfig.includeFreeway;
  $('tdxCityCheckboxes').querySelectorAll('input[type="checkbox"]').forEach(cb => {
    cb.checked = state.tdxConfig.cities.includes(cb.value);
  });
}

function showTdxFeedback(msg, isOk) {
  const box = $('tdxFeedback');
  box.textContent = msg;
  box.className = `tdx-feedback ${isOk ? 'fb-ok' : 'fb-err'}`;
  box.classList.remove('hidden');
}

/* ==================== MASTER RENDER ==================== */

function renderAll() {
  renderClockAndTelemetry();
  renderModeBanner();
  const allEnriched = getEnrichedStations();
  renderBrandStrip(allEnriched);
  renderCalculator();
  const filtered = getFilteredAndSortedStations(allEnriched);
  renderStationList(filtered);
  renderMapMarkers(filtered);

  // 供地圖 Popup 按鈕開啟詳情
  window.__openStationDetail = (sid) => {
    const found = allEnriched.find(s => s.id === sid);
    if (found) openStationDetailModal(found);
  };
}

/* ==================== INIT & EVENTS ==================== */

function applyTheme(theme) {
  state.theme = theme;
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('volttw-theme', theme);
  $('themeToggleBtn').textContent = theme === 'dark' ? '☀' : '☾';
  applyMapTiles();
}

function populateStaticOptions() {
  $('regionSelect').innerHTML = REGIONS.map(r =>
    `<option value="${r.id}">地區：${r.label}</option>`
  ).join('');

  $('teslaModelSelect').innerHTML = TESLA_MODELS.map(m =>
    `<option value="${m.id}" ${m.id === state.modelId ? 'selected' : ''}>${m.label}</option>`
  ).join('');

  $('tdxCityCheckboxes').innerHTML = TDX_CITY_OPTIONS.map(c => `
    <label class="checkbox-inline">
      <input type="checkbox" value="${c.code}" ${state.tdxConfig.cities.includes(c.code) ? 'checked' : ''} />
      <span>${c.zh}</span>
    </label>
  `).join('');
}

function bindEvents() {
  // Theme toggle
  $('themeToggleBtn').addEventListener('click', () => {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark');
  });

  // Time preset buttons
  document.querySelectorAll('.preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.preset-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.timePreset = btn.getAttribute('data-preset');
      renderAll();
    });
  });

  // Tier switch
  document.querySelectorAll('.tier-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tier-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.tier = btn.getAttribute('data-tier');
      renderAll();
    });
  });

  // Calculator toggle
  $('calcToggleHeader').addEventListener('click', () => {
    state.calcExpanded = !state.calcExpanded;
    $('calcBody').classList.toggle('hidden', !state.calcExpanded);
    $('calcExpandBtn').textContent = state.calcExpanded ? '收合試算器 ▲' : '展開試算器 ▼';
    $('calcExpandBtn').setAttribute('aria-expanded', String(state.calcExpanded));
  });

  const switchCalcMode = (mode) => {
    state.calcMode = mode;
    document.querySelectorAll('.mini-tab').forEach(t => {
      t.classList.toggle('active', t.getAttribute('data-calc-mode') === mode);
    });
    $('socInputs').classList.toggle('hidden', mode !== 'soc');
    $('kwhInputs').classList.toggle('hidden', mode !== 'kwh');
  };

  $('teslaModelSelect').addEventListener('change', (e) => {
    state.modelId = e.target.value;
    switchCalcMode(state.modelId === 'custom' ? 'kwh' : 'soc');
    renderAll();
  });

  document.querySelectorAll('.mini-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      switchCalcMode(tab.getAttribute('data-calc-mode'));
      renderAll();
    });
  });

  $('socFrom').addEventListener('input', (e) => {
    state.socFrom = Number(e.target.value);
    if (state.socTo <= state.socFrom) {
      state.socTo = Math.min(100, state.socFrom + 10);
      $('socTo').value = String(state.socTo);
    }
    renderAll();
  });

  $('socTo').addEventListener('input', (e) => {
    state.socTo = Number(e.target.value);
    if (state.socFrom >= state.socTo) {
      state.socFrom = Math.max(0, state.socTo - 10);
      $('socFrom').value = String(state.socFrom);
    }
    renderAll();
  });

  $('directKwhInput').addEventListener('input', (e) => {
    state.directKwh = Number(e.target.value) || 40;
    renderAll();
  });

  $('includeLossCheck').addEventListener('change', (e) => {
    state.includeLoss = e.target.checked;
    renderAll();
  });

  // Filters & search
  $('searchInput').addEventListener('input', (e) => {
    state.search = e.target.value;
    $('clearSearchBtn').classList.toggle('hidden', !state.search);
    renderAll();
  });

  $('clearSearchBtn').addEventListener('click', () => {
    state.search = '';
    $('searchInput').value = '';
    $('clearSearchBtn').classList.add('hidden');
    renderAll();
  });

  $('regionSelect').addEventListener('change', (e) => {
    state.region = e.target.value;
    renderAll();
  });

  $('connectorSelect').addEventListener('change', (e) => {
    state.connector = e.target.value;
    renderAll();
  });

  $('sortSelect').addEventListener('change', (e) => {
    state.sort = e.target.value;
    if (state.sort === 'distance' && !state.userLocation) {
      requestUserLocation();
    } else {
      renderAll();
    }
  });

  $('onlyAvailableCheck').addEventListener('change', (e) => {
    state.onlyAvailable = e.target.checked;
    renderAll();
  });

  $('onlyMajorBrandsCheck')?.addEventListener('change', (e) => {
    state.onlyMajorBrands = e.target.checked;
    renderAll();
  });

  document.querySelectorAll('.map-layer-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.map-layer-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.basemap = btn.getAttribute('data-basemap');
      applyMapTiles();
    });
  });

  $('resetFiltersBtn').addEventListener('click', () => {
    state.selectedBrand = 'all';
    state.region = 'all';
    state.connector = 'all';
    state.onlyAvailable = false;
    state.onlyMajorBrands = false;
    state.search = '';
    $('regionSelect').value = 'all';
    $('connectorSelect').value = 'all';
    $('onlyAvailableCheck').checked = false;
    if ($('onlyMajorBrandsCheck')) $('onlyMajorBrandsCheck').checked = false;
    $('searchInput').value = '';
    $('clearSearchBtn').classList.add('hidden');
    renderAll();
  });

  $('locateMeBtn').addEventListener('click', requestUserLocation);

  // View switch
  document.querySelectorAll('.view-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.view-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.view = btn.getAttribute('data-view');
      const ws = $('workspace');
      ws.className = `workspace view-${state.view}`;
      if (map && state.view !== 'list') {
        setTimeout(() => map.invalidateSize(), 80);
      }
    });
  });

  // Refresh button
  $('refreshDataBtn').addEventListener('click', () => {
    if (state.mode === 'tdx') {
      fetchLiveTdxStations(true);
    } else if (!state.serverAvailable) {
      fetchCloudTdxSnapshot();
    } else {
      renderAll();
    }
  });

  $('cloudReloadBtn')?.addEventListener('click', () => {
    fetchCloudTdxSnapshot();
  });

  // Station Detail Modal close
  $('closeStationModalBtn').addEventListener('click', () => $('stationModalBackdrop').classList.add('hidden'));
  $('stationModalBackdrop').addEventListener('click', (e) => {
    if (e.target === $('stationModalBackdrop')) $('stationModalBackdrop').classList.add('hidden');
  });

  // TDX Modal open / close
  const openTdxModal = () => {
    $('tdxFeedback').classList.add('hidden');
    syncTdxModalInputs();
    $('tdxModalBackdrop').classList.remove('hidden');
  };
  $('openTdxModalBtn').addEventListener('click', openTdxModal);
  $('bannerConnectBtn').addEventListener('click', openTdxModal);
  $('closeTdxModalBtn').addEventListener('click', () => $('tdxModalBackdrop').classList.add('hidden'));
  $('tdxModalBackdrop').addEventListener('click', (e) => {
    if (e.target === $('tdxModalBackdrop')) $('tdxModalBackdrop').classList.add('hidden');
  });

  // Switch back to demo mode
  $('switchToDemoBtn').addEventListener('click', async () => {
    if (state.serverAvailable) {
      await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearCredentials: true, persist: $('tdxPersistCheck').checked })
      });
    }
    state.tdxConfig.hasTdxCredentials = false;
    state.tdxConfig.clientIdMasked = '';
    state.tdxStations = [];
    state.mode = 'demo';
    $('tdxClientIdInput').value = '';
    $('tdxClientSecretInput').value = '';
    showTdxFeedback('已切換回展示模式。', true);
    renderAll();
  });

  // Submit TDX form
  $('tdxConfigForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!state.serverAvailable) {
      showTdxFeedback('尚未偵測到本機代理伺服器，請先雙擊「啟動網站.bat」啟動伺服器後再設定 TDX 金鑰。', false);
      return;
    }

    const clientId = $('tdxClientIdInput').value.trim();
    const clientSecret = $('tdxClientSecretInput').value.trim();
    const cities = Array.from($('tdxCityCheckboxes').querySelectorAll('input:checked')).map(cb => cb.value);
    const includeFreeway = $('tdxFreewayCheck').checked;
    const persist = $('tdxPersistCheck').checked;

    if (!clientId && !state.tdxConfig.hasTdxCredentials) {
      showTdxFeedback('請先輸入 TDX Client ID 與 Client Secret。', false);
      return;
    }
    if (cities.length === 0 && !includeFreeway) {
      showTdxFeedback('請至少勾選一個縣市或勾選國道服務區。', false);
      return;
    }

    const saveBtn = $('saveTdxBtn');
    saveBtn.disabled = true;
    saveBtn.textContent = '連線驗證中...';

    try {
      const payload = { cities, includeFreeway, persist, testConnection: true };
      if (clientId) payload.clientId = clientId;
      if (clientSecret) payload.clientSecret = clientSecret;

      const res = await fetch('/api/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const result = await res.json();
      if (!result.ok) throw new Error(result.error || '儲存失敗');

      if (result.config) {
        state.tdxConfig = { ...state.tdxConfig, ...result.config };
      }

      if (!result.tokenOk) {
        showTdxFeedback(result.message || 'TDX 驗證失敗，請確認 Client ID / Secret 是否正確。', false);
      } else {
        showTdxFeedback('TDX 驗證成功！正在載入全台充電站與即時空位...', true);
        const fetched = await fetchLiveTdxStations(true);
        if (fetched.ok) {
          showTdxFeedback(`連線成功！已載入 ${fetched.count} 座 Tesla 可用站點（${fetched.errors.length ? '部分端點略過：' + fetched.errors.slice(0, 2).join('; ') : '全部查詢完成'}）。`, true);
          setTimeout(() => $('tdxModalBackdrop').classList.add('hidden'), 1100);
        } else {
          showTdxFeedback(`已通過驗證，但抓取站點時發生錯誤：${fetched.error}`, false);
        }
      }
    } catch (err) {
      showTdxFeedback(`連線失敗：${err.message}`, false);
    } finally {
      saveBtn.disabled = false;
      saveBtn.textContent = '測試並連線 TDX';
    }
  });
}

function requestUserLocation() {
  if (!navigator.geolocation) {
    alert('此瀏覽器不支援定位功能');
    return;
  }
  const btn = $('locateMeBtn');
  btn.textContent = '📍 定位中...';
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      state.userLocation = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      btn.textContent = '📍 已定位（按距離排序）';
      state.sort = 'distance';
      $('sortSelect').value = 'distance';
      if (map) map.setView([state.userLocation.lat, state.userLocation.lng], 12);
      renderAll();
    },
    () => {
      btn.textContent = '📍 定位我的位置';
      alert('無法取得定位權限，將維持目前排序。');
    },
    { timeout: 8000 }
  );
}

/* ==================== BOOT ==================== */

document.addEventListener('DOMContentLoaded', () => {
  applyTheme(state.theme);
  populateStaticOptions();
  $('calcBody').classList.toggle('hidden', !state.calcExpanded);
  $('calcExpandBtn').textContent = state.calcExpanded ? '收合試算器 ▲' : '展開試算器 ▼';
  $('calcExpandBtn').setAttribute('aria-expanded', String(state.calcExpanded));
  initMap();
  bindEvents();
  renderAll();
  loadServerConfigAndData();

  // 每秒更新時鐘，每 60 秒重新刷新電價與即時空位
  setInterval(() => {
    renderClockAndTelemetry();
  }, 1000);

  setInterval(() => {
    if (state.mode === 'tdx') {
      fetchLiveTdxStations(false);
    } else if (!state.serverAvailable) {
      fetchCloudTdxSnapshot();
    } else if (state.timePreset === 'live') {
      renderAll();
    }
  }, 60000);
});
