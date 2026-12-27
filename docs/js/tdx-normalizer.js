/**
 * 交通部 TDX 綠色運輸充電樁 v1 資料標準化模組
 * - 解析 Station / Connector / ConnectorLiveStatus / ChargingRate / ParkingRate
 * - 依據交通部代碼表過濾 Tesla 可用槍頭（2 = CCS2、4 = Tesla TPC、6 = Type 2 AC）
 * - 透過 OperatorID（統一編號）與站名關鍵字自動對應台灣 7 大品牌
 * - 與內建站點融合並清楚區分「TDX 即時」與「請見官方 App」狀態
 */

import { BRANDS } from './tariffs.js';

// 交通部電動車充電站(樁)資料標準 ConnectorType 代碼
export const TDX_CONNECTOR_MAP = {
  1: { name: 'CCS1', teslaNative: false, isDc: true },
  2: { name: 'CCS2', teslaNative: true, isDc: true },
  3: { name: 'CHAdeMO', teslaNative: false, isDc: true },
  4: { name: 'TPC', teslaNative: true, isDc: true },
  5: { name: 'J1772', teslaNative: false, isDc: false },
  6: { name: 'Type 2 (AC)', teslaNative: true, isDc: false },
  254: { name: '其他', teslaNative: false, isDc: false },
  255: { name: '未知', teslaNative: false, isDc: false }
};

export const CITY_TO_REGION = {
  Taipei: { zh: '臺北市', region: 'north' },
  NewTaipei: { zh: '新北市', region: 'north' },
  Keelung: { zh: '基隆市', region: 'north' },
  Taoyuan: { zh: '桃園市', region: 'taozhumiao' },
  Hsinchu: { zh: '新竹市', region: 'taozhumiao' },
  HsinchuCounty: { zh: '新竹縣', region: 'taozhumiao' },
  MiaoliCounty: { zh: '苗栗縣', region: 'taozhumiao' },
  Taichung: { zh: '臺中市', region: 'central' },
  ChanghuaCounty: { zh: '彰化縣', region: 'central' },
  NantouCounty: { zh: '南投縣', region: 'central' },
  YunlinCounty: { zh: '雲林縣', region: 'south_mid' },
  Chiayi: { zh: '嘉義市', region: 'south_mid' },
  ChiayiCounty: { zh: '嘉義縣', region: 'south_mid' },
  Tainan: { zh: '臺南市', region: 'south_mid' },
  Kaohsiung: { zh: '高雄市', region: 'kaoping' },
  PingtungCounty: { zh: '屏東縣', region: 'kaoping' },
  YilanCounty: { zh: '宜蘭縣', region: 'east' },
  HualienCounty: { zh: '花蓮縣', region: 'east' },
  TaitungCounty: { zh: '臺東縣', region: 'east' }
};

function readZh(val) {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  return (val.Zh_tw || val.zh_tw || val.Zh || val.En || '').toString().trim();
}

/**
 * 依據 OperatorID（統編）或名稱關鍵字判斷品牌
 */
export function detectBrandId(operatorId = '', stationName = '', operatorName = '') {
  const opClean = String(operatorId || '').replace(/[^0-9a-zA-Z]/g, '').toLowerCase();
  const text = `${stationName} ${operatorName} ${operatorId}`.toLowerCase();

  for (const brand of Object.values(BRANDS)) {
    if (brand.id === 'other') continue;
    if (opClean && brand.tdxOperatorIds.some(id => opClean.includes(id))) {
      return brand.id;
    }
  }
  for (const brand of Object.values(BRANDS)) {
    if (brand.id === 'other') continue;
    if (brand.tdxKeywords.some(kw => text.includes(kw.toLowerCase()))) {
      return brand.id;
    }
  }
  return 'other';
}

/**
 * 從 TDX ChargingRate 文字描述中嘗試擷取每度電費率數字
 */
function parseRateFromText(text) {
  if (!text) return null;
  const s = String(text);
  // 匹配例如 "8.5元/度"、"每度9元"、"$12/kWh"
  const m = s.match(/(\d+(?:\.\d+)?)\s*(?:元\s*\/\s*度|元\/kWh|\/\s*kWh)/i)
    || s.match(/每度\s*(\d+(?:\.\d+)?)\s*元?/);
  if (m) {
    const val = parseFloat(m[1]);
    if (val >= 2 && val <= 30) return val;
  }
  return null;
}

/**
 * 安全解析充電槍功率（kW）
 * 交通部 TDX Connector 的 Power 欄位有時為 1(AC)/2(DC) 類型代碼而非 kW，
 * 或以瓦特 W 回傳（如 180000），需正規化並排除不合理的低代碼值。
 */
function parseConnectorPowerKw(c, isDc) {
  const candidates = [
    c.MaxPower,
    c.MaxElectricPower,
    c.ChargingPower,
    c.OutputPower,
    c.MaxOutputPower,
    c.RatedPower,
    c.PowerKw,
    c.ElectricPower,
    c.Power
  ];
  for (const raw of candidates) {
    if (raw === undefined || raw === null || raw === '') continue;
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) continue;
    // 若大於 2000 視為瓦特 (W) 換算 kW
    const kw = num > 2000 ? Math.round(num / 1000) : Math.round(num);
    // 直流快充若數值 <= 5 屬於 TDX PowerType 代碼 (1=AC, 2=DC)，略過不當成 kW
    if (isDc && kw <= 5) continue;
    if (kw >= 3 && kw <= 1000) return kw;
  }
  return null;
}

function cleanParkingNote(rawParking, rawDesc) {
  const clean = (s) => {
    const t = String(s || '').trim();
    if (!t || t === '0' || t === '無' || t === 'null' || t === 'N/A' || t === '-') return '';
    return t;
  };
  return clean(rawParking) || clean(rawDesc) || '停車費依現場公告';
}

/**
 * 將後端代理回傳的原始 TDX bundle 正規化為前端統一站點陣列
 */
export function normalizeTdxBundle(bundle, { includeSlowAc = false } = {}) {
  const rawStations = Array.isArray(bundle?.stations) ? bundle.stations : [];
  const rawConnectors = Array.isArray(bundle?.connectors) ? bundle.connectors : [];
  const rawLive = Array.isArray(bundle?.liveStatuses) ? bundle.liveStatuses : [];
  const rawRates = Array.isArray(bundle?.chargingRates) ? bundle.chargingRates : [];

  // 1. 依 StationID 彙整 Connectors
  const connectorsByStation = new Map();
  for (const item of rawConnectors) {
    const sid = item.StationID || item.ChargingStationID;
    if (!sid) continue;
    if (!connectorsByStation.has(sid)) connectorsByStation.set(sid, []);
    connectorsByStation.get(sid).push(item);
  }

  // 2. 依 StationID 彙整即時槍況（ConnectorLiveStatus）
  const liveByStation = new Map();
  for (const row of rawLive) {
    const sid = row.StationID || row.ChargingStationID;
    if (!sid) continue;
    if (!liveByStation.has(sid)) liveByStation.set(sid, []);
    liveByStation.get(sid).push(row);
  }

  // 3. 依 StationID 彙整費率說明
  const rateByStation = new Map();
  for (const row of rawRates) {
    const sid = row.StationID || row.ChargingStationID;
    if (!sid) continue;
    const desc = readZh(row.ChargingRate) || readZh(row.RateDescription) || readZh(row.Description) || '';
    if (desc) rateByStation.set(sid, desc);
  }

  const normalized = [];

  for (const st of rawStations) {
    const sid = st.StationID || st.ChargingStationID;
    const name = readZh(st.StationName) || readZh(st.Name) || '未命名充電站';
    const lat = Number(st.PositionLat ?? st.StationPosition?.PositionLat ?? st.Location?.PositionLat);
    const lng = Number(st.PositionLon ?? st.StationPosition?.PositionLon ?? st.Location?.PositionLon);
    if (!sid || !Number.isFinite(lat) || !Number.isFinite(lng) || lat === 0 || lng === 0) continue;

    const brandId = detectBrandId(st.OperatorID, name, readZh(st.OperatorName));
    const stConnectors = connectorsByStation.get(sid) || st.Connectors || [];
    const stLive = liveByStation.get(sid) || [];

    // 過濾出 Tesla 可用槍頭（CCS2 = 2, TPC = 4, 以及選配 Type 2 AC = 6）
    const connectorSummary = new Map();
    let maxPowerKw = 0;
    let teslaConnectorCount = 0;

    const inspectConnector = (c) => {
      const code = Number(c.ConnectorType ?? c.Type ?? 255);
      const spec = TDX_CONNECTOR_MAP[code];
      if (!spec || !spec.teslaNative) return false;
      if (!includeSlowAc && !spec.isDc) return false;

      const power = parseConnectorPowerKw(c, spec.isDc);
      if (power && power > maxPowerKw) maxPowerKw = power;
      const qty = Number(c.Quantity ?? 1) || 1;
      teslaConnectorCount += qty;

      const prev = connectorSummary.get(spec.name) || { type: spec.name, powerKw: power, total: 0 };
      prev.total += qty;
      if (power) prev.powerKw = Math.max(prev.powerKw || 0, power);
      connectorSummary.set(spec.name, prev);
      return true;
    };

    for (const c of stConnectors) inspectConnector(c);

    // 若 Connector 清單空，試從即時狀態或站點描述推斷 Tesla 相容槍
    if (teslaConnectorCount === 0 && stLive.length > 0) {
      for (const l of stLive) inspectConnector(l);
    }

    // 僅保留 Tesla 可用站點（若屬於 Tesla 品牌則無條件保留）
    if (teslaConnectorCount === 0 && brandId !== 'tesla') continue;

    const connectorsArr = connectorSummary.size > 0
      ? Array.from(connectorSummary.values())
      : [{ type: 'CCS2', powerKw: brandId === 'tesla' ? 250 : 180, total: Number(st.Spaces || st.ChargingPoints || 4) }];

    const totalStalls = Math.max(
      teslaConnectorCount || 0,
      connectorsArr.reduce((acc, c) => acc + c.total, 0),
      Number(st.Spaces || 0)
    );

    // 計算即時空位（優先過濾出 Tesla 可用槍的即時狀態）
    const teslaLiveRows = stLive.filter(l => {
      if (l.ConnectorType === undefined || l.ConnectorType === null) return true;
      const spec = TDX_CONNECTOR_MAP[Number(l.ConnectorType)];
      if (!spec) return true;
      return spec.teslaNative && (includeSlowAc || spec.isDc);
    });

    let availability;
    if (teslaLiveRows.length > 0) {
      let available = 0;
      let charging = 0;
      let faulted = 0;
      let latestUpdate = '';
      for (const l of teslaLiveRows) {
        const code = Number(l.ConnectorStatus);
        // 交通部標準：1 = 可使用(Available)；2 = 使用中(Charging)；0/3/4 = 離線/故障/不可用
        if (code === 1) available++;
        else if (code === 2) charging++;
        else faulted++;
        if (l.UpdateTime && l.UpdateTime > latestUpdate) latestUpdate = l.UpdateTime;
      }
      availability = {
        available,
        charging,
        faulted,
        total: Math.max(totalStalls, teslaLiveRows.length),
        source: 'tdx',
        sourceLabel: 'TDX 即時',
        updatedAt: latestUpdate || new Date().toISOString()
      };
    } else {
      availability = {
        available: null,
        charging: null,
        faulted: null,
        total: totalStalls,
        source: brandId === 'tesla' ? 'app_only' : 'tdx_static',
        sourceLabel: brandId === 'tesla' ? '請見 Tesla App' : 'TDX 靜態站點',
        updatedAt: st.UpdateTime || null
      };
    }

    const cityEn = st._sourceCity || 'Taipei';
    const isFreeway = Boolean(st._isFreeway);
    const cityMeta = CITY_TO_REGION[cityEn] || { zh: readZh(st.City) || '台灣', region: 'north' };
    const rateDesc = rateByStation.get(sid) || readZh(st.ChargingRate) || '';
    const parsedFlatRate = parseRateFromText(rateDesc);

    normalized.push({
      id: `tdx-${sid}`,
      brandId,
      name,
      city: cityMeta.zh,
      cityEn,
      region: isFreeway ? 'freeway' : cityMeta.region,
      isFreeway,
      address: readZh(st.Address) || readZh(st.LocationDescription) || `${cityMeta.zh}（TDX 座標定位）`,
      lat,
      lng,
      maxPowerKw: maxPowerKw || (brandId === 'tesla' ? 250 : 0),
      connectors: connectorsArr,
      totalStalls: availability.total,
      parkingNote: cleanParkingNote(readZh(st.ParkingRate), readZh(st.Description)),
      tdxRateText: rateDesc,
      rateOverride: parsedFlatRate && brandId === 'other'
        ? { flat: parsedFlatRate, label: 'TDX 公告費率' }
        : null,
      amenities: [
        isFreeway ? '國道服務區' : cityMeta.zh,
        availability.source === 'tdx' ? 'TDX 即時槍況' : 'TDX 公開站點',
        maxPowerKw ? `${maxPowerKw}kW` : 'DC 快充'
      ],
      availability
    });
  }

  return normalized;
}
