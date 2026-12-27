/**
 * 台灣 7 大 Tesla 可用快充品牌 — 公開時間電價即時算價引擎
 * 支援夏月（6–9 月）／非夏月（10–5 月）、平日尖峰／離峰／週末假日、
 * 一般非會員 / 免費會員 / 月租訂閱 VIP 費率切換，以及跨時段倒數計算。
 */

export const BRANDS = {
  tesla: {
    id: 'tesla',
    name: 'Tesla 超充',
    fullName: 'Tesla Supercharger（台灣特斯拉）',
    shortCode: 'TESLA',
    color: '#e82127',
    bgTint: 'rgba(232, 33, 39, 0.14)',
    tdxOperatorIds: ['42861108'],
    tdxKeywords: ['特斯拉', 'tesla', 'supercharger'],
    billingRule: '依站點時間電價計費，Tesla 車主插槍即充（超時佔用費另計）。',
    liveDataNote: 'Tesla 官方未對外開放免費即時空位 API，即時車位請以車機或 Tesla App 為準。',
    subscriptionNote: 'Tesla 車主免月費即享車主費率（此方案顯示相同車主優惠價）。',
    appUrl: 'https://www.tesla.com/zh_tw/supercharger',
    // 平日尖峰 07:30–22:30；週末全日統一價
    schedule: {
      type: 'tesla',
      peakStartMin: 7 * 60 + 30,
      peakEndMin: 22 * 60 + 30,
      rates: {
        nonSummer: {
          guest:        { peak: 13.0, offPeak: 6.0, weekend: 7.0 },
          member:       { peak: 13.0, offPeak: 6.0, weekend: 7.0 },
          subscription: { peak: 13.0, offPeak: 6.0, weekend: 7.0 }
        },
        summer: {
          guest:        { peak: 13.5, offPeak: 6.4, weekend: 7.3 },
          member:       { peak: 13.5, offPeak: 6.4, weekend: 7.3 },
          subscription: { peak: 13.5, offPeak: 6.4, weekend: 7.3 }
        }
      }
    }
  },
  upower: {
    id: 'upower',
    name: 'U-POWER',
    fullName: 'U-POWER 旭電馳科研',
    shortCode: 'UPWR',
    color: '#06b6d4',
    bgTint: 'rgba(6, 182, 212, 0.14)',
    tdxOperatorIds: ['83420389'],
    tdxKeywords: ['u-power', 'upower', '旭電馳'],
    billingRule: '以「插槍起充時間」單一費率計整筆，不跨時段拆算；非會員採單一高費率。',
    liveDataNote: '可透過 TDX 取得已串接站點即時槍數，完整即時狀態請參閱 U-POWER App。',
    subscriptionNote: 'VIP / 合作車廠方案估算約享會員價 95 折或點數回饋。',
    appUrl: 'https://www.u-power.com.tw/',
    schedule: {
      type: 'taipower',
      nonSummerPeak: [15 * 60, 21 * 60],
      summerPeak: [16 * 60, 22 * 60],
      rates: {
        nonSummer: {
          guest:        { peak: 14.0, offPeak: 14.0, weekend: 14.0 },
          member:       { peak: 13.5, offPeak: 6.9,  weekend: 8.5 },
          subscription: { peak: 12.8, offPeak: 6.5,  weekend: 8.0 }
        },
        summer: {
          guest:        { peak: 14.0, offPeak: 14.0, weekend: 14.0 },
          member:       { peak: 13.9, offPeak: 7.2,  weekend: 8.9 },
          subscription: { peak: 13.2, offPeak: 6.8,  weekend: 8.4 }
        }
      }
    }
  },
  evoasis: {
    id: 'evoasis',
    name: 'EVOASIS',
    fullName: 'EVOASIS 源點科技',
    shortCode: 'EVOA',
    color: '#22c55e',
    bgTint: 'rgba(34, 197, 94, 0.14)',
    tdxOperatorIds: ['85051710'],
    tdxKeywords: ['evoasis', '源點科技'],
    billingRule: '結合台電尖離峰「星晴電價」與月租訂閱制，部分國道與中油站點有專屬費率。',
    liveDataNote: '源點科技已登錄於 TDX 營運商體系，串接 TDX 金鑰可取得即時槍數。',
    subscriptionNote: '月租訂閱方案（如月付 $688 享指定 DC 站 75 折），離峰每度低至 $4.9 起。',
    appUrl: 'https://www.evoasis.com.tw/',
    schedule: {
      type: 'taipower',
      nonSummerPeak: [15 * 60, 21 * 60],
      summerPeak: [16 * 60, 22 * 60],
      rates: {
        nonSummer: {
          guest:        { peak: 14.9, offPeak: 8.5, weekend: 9.8 },
          member:       { peak: 12.7, offPeak: 6.5, weekend: 8.4 },
          subscription: { peak: 9.5,  offPeak: 4.9, weekend: 6.3 }
        },
        summer: {
          guest:        { peak: 15.2, offPeak: 8.8, weekend: 10.2 },
          member:       { peak: 13.8, offPeak: 6.8, weekend: 8.8 },
          subscription: { peak: 10.4, offPeak: 5.1, weekend: 6.6 }
        }
      }
    }
  },
  tail: {
    id: 'tail',
    name: 'TAIL 特爾電力',
    fullName: 'TAIL 特爾電力（北基國際）',
    shortCode: 'TAIL',
    color: '#f59e0b',
    bgTint: 'rgba(245, 158, 11, 0.14)',
    tdxOperatorIds: ['90379960', '22959150'],
    tdxKeywords: ['tail', '特爾電力', '北基'],
    billingRule: '採尖離峰時間電價，週末常有親民全日離峰價，特定合作場域常推破盤優惠。',
    liveDataNote: '串接 TDX 金鑰可查詢已回傳站點即時狀態，完整槍況詳見 TAIL App。',
    subscriptionNote: '專案儲值／限時優惠站點離峰最低可達 $5.8/度。',
    appUrl: 'https://www.tail-ev.com/',
    schedule: {
      type: 'taipower',
      nonSummerPeak: [15 * 60, 21 * 60],
      summerPeak: [16 * 60, 22 * 60],
      rates: {
        nonSummer: {
          guest:        { peak: 13.8, offPeak: 8.0, weekend: 8.2 },
          member:       { peak: 12.5, offPeak: 6.6, weekend: 6.8 },
          subscription: { peak: 11.5, offPeak: 5.8, weekend: 6.2 }
        },
        summer: {
          guest:        { peak: 14.2, offPeak: 8.4, weekend: 8.6 },
          member:       { peak: 13.2, offPeak: 6.9, weekend: 7.2 },
          subscription: { peak: 12.0, offPeak: 6.1, weekend: 6.5 }
        }
      }
    }
  },
  evalue: {
    id: 'evalue',
    name: 'EVALUE',
    fullName: 'EVALUE 華城電能',
    shortCode: 'EVAL',
    color: '#3b82f6',
    bgTint: 'rgba(59, 130, 246, 0.14)',
    tdxOperatorIds: ['90807408'],
    tdxKeywords: ['evalue', '華城電能', '華城'],
    billingRule: '依商場、飯店與自建站各場域公告時間電價，部分站點可折抵停車費。',
    liveDataNote: '華城電能已登錄於 TDX 營運商體系（統編 90807408），可由 TDX 取得即時狀態。',
    subscriptionNote: 'VIP 等級回饋與合作車主優惠約享 9 折（實際以 App 會員等級為準）。',
    appUrl: 'https://www.evalue.com.tw/',
    schedule: {
      type: 'taipower',
      nonSummerPeak: [15 * 60, 21 * 60],
      summerPeak: [16 * 60, 22 * 60],
      rates: {
        nonSummer: {
          guest:        { peak: 14.2, offPeak: 9.2, weekend: 9.8 },
          member:       { peak: 13.2, offPeak: 8.0, weekend: 8.8 },
          subscription: { peak: 11.9, offPeak: 7.2, weekend: 7.9 }
        },
        summer: {
          guest:        { peak: 14.8, offPeak: 9.6, weekend: 10.2 },
          member:       { peak: 13.8, offPeak: 8.4, weekend: 9.2 },
          subscription: { peak: 12.4, offPeak: 7.6, weekend: 8.3 }
        }
      }
    }
  },
  icharging: {
    id: 'icharging',
    name: 'iCharging',
    fullName: 'iCharging 中興電工',
    shortCode: 'iCHG',
    color: '#8b5cf6',
    bgTint: 'rgba(139, 92, 246, 0.14)',
    tdxOperatorIds: ['11099306', '83148935'],
    tdxKeywords: ['icharging', '中興電工', '嘟嘟房'],
    billingRule: '國道服務區與市區嘟嘟房主力品牌，支援插槍即充與 iParking 會員優惠。',
    liveDataNote: '國道服務區站點多已透過高公局回傳 TDX，串接後可查即時槍況。',
    subscriptionNote: '搭配 iParking 儲值／合作銀行信用卡離峰優惠估算。',
    appUrl: 'https://www.icharging.com.tw/',
    schedule: {
      type: 'taipower',
      nonSummerPeak: [15 * 60, 21 * 60],
      summerPeak: [16 * 60, 22 * 60],
      rates: {
        nonSummer: {
          guest:        { peak: 12.5, offPeak: 9.5, weekend: 10.0 },
          member:       { peak: 11.5, offPeak: 7.5, weekend: 8.5 },
          subscription: { peak: 10.5, offPeak: 6.2, weekend: 7.5 }
        },
        summer: {
          guest:        { peak: 13.0, offPeak: 9.8, weekend: 10.5 },
          member:       { peak: 12.0, offPeak: 7.9, weekend: 8.9 },
          subscription: { peak: 11.0, offPeak: 6.6, weekend: 7.9 }
        }
      }
    }
  },
  nhoatcc: {
    id: 'nhoatcc',
    name: 'NHOA.TCC',
    fullName: 'NHOA.TCC 台泥儲能',
    shortCode: 'NHOA',
    color: '#14b8a6',
    bgTint: 'rgba(20, 184, 166, 0.14)',
    tdxOperatorIds: ['83498761', '11913502'],
    tdxKeywords: ['nhoa', 'tcc', '台泥儲能', '台泥'],
    billingRule: '充儲一體綠電站點，支援「跨時段實際用電自動分段計費」。',
    liveDataNote: '串接 TDX 可查詢已開放站點狀態，完整站點與預約功能見 NHOA.TCC LINE 官方帳號。',
    subscriptionNote: '綠電儲能會員／企業合作方案估算約 9 折優惠。',
    appUrl: 'https://www.evnhoatcc.com.tw/',
    schedule: {
      type: 'taipower',
      nonSummerPeak: [15 * 60, 21 * 60],
      summerPeak: [16 * 60, 22 * 60],
      rates: {
        nonSummer: {
          guest:        { peak: 14.5, offPeak: 9.5, weekend: 9.8 },
          member:       { peak: 13.8, offPeak: 8.0, weekend: 8.5 },
          subscription: { peak: 12.6, offPeak: 7.2, weekend: 7.8 }
        },
        summer: {
          guest:        { peak: 14.9, offPeak: 9.8, weekend: 10.2 },
          member:       { peak: 14.2, offPeak: 8.3, weekend: 8.8 },
          subscription: { peak: 13.0, offPeak: 7.5, weekend: 8.1 }
        }
      }
    }
  },
  other: {
    id: 'other',
    name: '其他品牌 (TDX)',
    fullName: '其他 TDX 公開充電營運商',
    shortCode: 'OTHER',
    color: '#94a3b8',
    bgTint: 'rgba(148, 163, 184, 0.14)',
    tdxOperatorIds: [],
    tdxKeywords: [],
    billingRule: '依 TDX 站點公告費率或現場牌價計算。',
    liveDataNote: '直接由 TDX 綠色運輸充電樁 API 匯入之相容站點。',
    subscriptionNote: '實際優惠請見各場域營運商公告。',
    appUrl: 'https://tdx.transportdata.tw/',
    schedule: {
      type: 'taipower',
      nonSummerPeak: [15 * 60, 21 * 60],
      summerPeak: [16 * 60, 22 * 60],
      rates: {
        nonSummer: {
          guest:        { peak: 12.0, offPeak: 8.0, weekend: 8.5 },
          member:       { peak: 11.5, offPeak: 7.5, weekend: 8.0 },
          subscription: { peak: 11.0, offPeak: 7.0, weekend: 7.5 }
        },
        summer: {
          guest:        { peak: 12.5, offPeak: 8.5, weekend: 9.0 },
          member:       { peak: 12.0, offPeak: 8.0, weekend: 8.5 },
          subscription: { peak: 11.5, offPeak: 7.5, weekend: 8.0 }
        }
      }
    }
  }
};

export const MAJOR_BRAND_IDS = ['tesla', 'upower', 'evoasis', 'tail', 'evalue', 'icharging', 'nhoatcc'];

export const TESLA_MODELS = [
  { id: 'm3-rwd', label: 'Model 3 RWD (60 kWh)', capacityKwh: 60 },
  { id: 'm3-lr', label: 'Model 3 LR / Perf (78 kWh)', capacityKwh: 78 },
  { id: 'my-rwd', label: 'Model Y RWD (60 kWh)', capacityKwh: 60 },
  { id: 'my-lr', label: 'Model Y LR / Perf (78 kWh)', capacityKwh: 78 },
  { id: 'msx', label: 'Model S / X (100 kWh)', capacityKwh: 100 },
  { id: 'custom', label: '自訂度數 (kWh)', capacityKwh: 75 }
];

/**
 * 將任意 Date 轉換為台灣時間 (UTC+8) 的結構化物件
 */
export function getTaiwanTimeParts(date = new Date()) {
  const utcMs = date.getTime() + date.getTimezoneOffset() * 60000;
  const tw = new Date(utcMs + 8 * 3600 * 1000);
  const year = tw.getFullYear();
  const month = tw.getMonth() + 1; // 1..12
  const day = tw.getDate();
  const dayOfWeek = tw.getDay(); // 0=Sun, 6=Sat
  const hour = tw.getHours();
  const minute = tw.getMinutes();
  const second = tw.getSeconds();
  const minuteOfDay = hour * 60 + minute;
  const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;
  const isSummer = month >= 6 && month <= 9;

  return {
    year, month, day, dayOfWeek, hour, minute, second,
    minuteOfDay, isWeekend, isSummer,
    seasonKey: isSummer ? 'summer' : 'nonSummer',
    seasonLabel: isSummer ? '夏月 (6–9月)' : '非夏月 (10–5月)',
    weekdayLabel: ['週日', '週一', '週二', '週三', '週四', '週五', '週六'][dayOfWeek],
    clockText: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}`,
    dateText: `${year}/${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}`
  };
}

/**
 * 取得台電基準尖離峰時段摘要（供上方狀態列顯示與倒數）
 */
export function getGridPeriodSummary(date = new Date()) {
  const tw = getTaiwanTimeParts(date);
  const [peakStart, peakEnd] = tw.isSummer ? [16 * 60, 22 * 60] : [15 * 60, 21 * 60];
  const peakRangeText = tw.isSummer ? '16:00–22:00' : '15:00–21:00';

  if (tw.isWeekend) {
    // 計算距離週一 00:00（離峰延續至週一尖峰開始）
    const daysToMonday = tw.dayOfWeek === 6 ? 2 : 1;
    const minsLeft = daysToMonday * 1440 - tw.minuteOfDay + peakStart;
    return {
      period: 'weekend',
      label: '週末假日費率',
      badgeClass: 'period-weekend',
      detail: `${tw.seasonLabel} · ${tw.weekdayLabel} 全日假日價`,
      nextTransitionText: `距平日尖峰約 ${formatDuration(minsLeft)}`,
      peakRangeText
    };
  }

  if (tw.minuteOfDay >= peakStart && tw.minuteOfDay < peakEnd) {
    const minsLeft = peakEnd - tw.minuteOfDay;
    return {
      period: 'peak',
      label: `平日尖峰 (${peakRangeText})`,
      badgeClass: 'period-peak',
      detail: `${tw.seasonLabel} · ${tw.weekdayLabel} 高電價時段`,
      nextTransitionText: `${formatDuration(minsLeft)} 後轉離峰省電費`,
      peakRangeText
    };
  }

  let minsToPeak;
  if (tw.minuteOfDay < peakStart) {
    minsToPeak = peakStart - tw.minuteOfDay;
  } else {
    // 過了尖峰，若明天是週六則為假日
    if (tw.dayOfWeek === 5) {
      const minsToWeekend = 1440 - tw.minuteOfDay;
      return {
        period: 'offPeak',
        label: '平日離峰（省錢時段）',
        badgeClass: 'period-offpeak',
        detail: `${tw.seasonLabel} · ${tw.weekdayLabel} 夜間低價`,
        nextTransitionText: `${formatDuration(minsToWeekend)} 後進入週末費率`,
        peakRangeText
      };
    }
    minsToPeak = 1440 - tw.minuteOfDay + peakStart;
  }

  return {
    period: 'offPeak',
    label: '平日離峰（省錢時段）',
    badgeClass: 'period-offpeak',
    detail: `${tw.seasonLabel} · ${tw.weekdayLabel} 最低價時段`,
    nextTransitionText: `距下次尖峰還有 ${formatDuration(minsToPeak)}`,
    peakRangeText
  };
}

export function formatDuration(totalMinutes) {
  const mins = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h >= 24) {
    const d = Math.floor(h / 24);
    const remH = h % 24;
    return `${d} 天 ${remH} 小時`;
  }
  if (h === 0) return `${m} 分`;
  if (m === 0) return `${h} 小時`;
  return `${h} 小時 ${m} 分`;
}

/**
 * 計算特定品牌（及選配站點覆寫）在指定時間與會員等級的即時電價
 */
export function evaluateBrandRate(brandId, date = new Date(), tier = 'member', station = null) {
  const brand = BRANDS[brandId] || BRANDS.other;
  const tw = getTaiwanTimeParts(date);
  const sched = brand.schedule;
  const seasonRates = sched.rates[tw.seasonKey];
  const tierRates = seasonRates[tier] || seasonRates.member;

  let period = 'offPeak';
  let periodLabel = '平日離峰';
  let nextChangeMins = 0;
  let nextRate = tierRates.peak;

  if (tw.isWeekend) {
    period = 'weekend';
    periodLabel = '週末假日';
    nextChangeMins = (tw.dayOfWeek === 6 ? 2 : 1) * 1440 - tw.minuteOfDay;
    nextRate = tierRates.offPeak;
  } else if (sched.type === 'tesla') {
    if (tw.minuteOfDay >= sched.peakStartMin && tw.minuteOfDay < sched.peakEndMin) {
      period = 'peak';
      periodLabel = '尖峰 (07:30–22:30)';
      nextChangeMins = sched.peakEndMin - tw.minuteOfDay;
      nextRate = tierRates.offPeak;
    } else {
      period = 'offPeak';
      periodLabel = '離峰 (22:30–07:30)';
      nextChangeMins = tw.minuteOfDay < sched.peakStartMin
        ? sched.peakStartMin - tw.minuteOfDay
        : 1440 - tw.minuteOfDay + sched.peakStartMin;
      nextRate = tw.dayOfWeek === 5 && tw.minuteOfDay >= sched.peakEndMin
        ? tierRates.weekend
        : tierRates.peak;
    }
  } else {
    const [pStart, pEnd] = tw.isSummer ? sched.summerPeak : sched.nonSummerPeak;
    const pText = tw.isSummer ? '16:00–22:00' : '15:00–21:00';
    if (tw.minuteOfDay >= pStart && tw.minuteOfDay < pEnd) {
      period = 'peak';
      periodLabel = `尖峰 (${pText})`;
      nextChangeMins = pEnd - tw.minuteOfDay;
      nextRate = tierRates.offPeak;
    } else {
      period = 'offPeak';
      periodLabel = '平日離峰';
      nextChangeMins = tw.minuteOfDay < pStart
        ? pStart - tw.minuteOfDay
        : 1440 - tw.minuteOfDay + pStart;
      nextRate = tw.dayOfWeek === 5 && tw.minuteOfDay >= pEnd
        ? tierRates.weekend
        : tierRates.peak;
    }
  }

  let currentPrice = tierRates[period];
  let rateSource = '品牌時間電價';

  // 若站點有特別活動價或 TDX 回傳明確單一數字費率
  if (station && station.rateOverride) {
    const ov = station.rateOverride;
    if (typeof ov[tier]?.[period] === 'number') {
      currentPrice = ov[tier][period];
      rateSource = ov.label || '站點專案費率';
    } else if (typeof ov.flat === 'number') {
      // 針對國道專案或 TDX 單一牌價，依會員等級微調或直接套用
      const ratio = tier === 'subscription' ? 0.92 : tier === 'guest' ? 1.08 : 1.0;
      currentPrice = round1(ov.flat * ratio);
      rateSource = ov.label || 'TDX 站點費率';
    }
  }

  const offPeakBest = tierRates.offPeak;
  const peakWorst = tierRates.peak;

  return {
    brandId: brand.id,
    price: round1(currentPrice),
    period,
    periodLabel,
    seasonLabel: tw.seasonLabel,
    tier,
    rateSource,
    offPeakPrice: round1(offPeakBest),
    peakPrice: round1(peakWorst),
    weekendPrice: round1(tierRates.weekend),
    nextChangeMins,
    nextRate: round1(nextRate),
    allTiersNow: {
      guest: round1(seasonRates.guest[period]),
      member: round1(seasonRates.member[period]),
      subscription: round1(seasonRates.subscription[period])
    }
  };
}

/**
 * 產生指定品牌當日 24 小時（每小時）費率陣列，供時間軸條狀圖使用
 */
export function get24HourTimeline(brandId, date = new Date(), tier = 'member') {
  const tw = getTaiwanTimeParts(date);
  const points = [];
  for (let h = 0; h < 24; h++) {
    // 構造該台灣日期的 h:30 時間點
    const utcMs = Date.UTC(tw.year, tw.month - 1, tw.day, h - 8, 30, 0);
    const sampleDate = new Date(utcMs);
    const info = evaluateBrandRate(brandId, sampleDate, tier);
    points.push({
      hour: h,
      price: info.price,
      period: info.period,
      isCurrent: h === tw.hour
    });
  }
  return points;
}

/**
 * 取得快速時段預覽的模擬 Date（保留今天日期或切換平日/週末）
 */
export function buildPresetTime(presetKey) {
  if (presetKey === 'live') return new Date();
  const now = getTaiwanTimeParts(new Date());
  // 找一個參考平日（週三）與週末（週六），保留目前月份以反映正確夏月/非夏月
  let targetDay = now.day;
  const baseDate = new Date(Date.UTC(now.year, now.month - 1, targetDay, 4, 0, 0));
  const dow = getTaiwanTimeParts(baseDate).dayOfWeek;

  if (presetKey === 'weekday-offpeak') {
    // 調到平日 10:30
    const delta = dow === 0 ? 1 : dow === 6 ? 2 : 0;
    return new Date(Date.UTC(now.year, now.month - 1, targetDay + delta, 10 - 8, 30, 0));
  }
  if (presetKey === 'weekday-peak') {
    // 調到平日 18:30（同時落入夏月 16-22 與非夏月 15-21 及 Tesla 07:30-22:30 尖峰）
    const delta = dow === 0 ? 1 : dow === 6 ? 2 : 0;
    return new Date(Date.UTC(now.year, now.month - 1, targetDay + delta, 18 - 8, 30, 0));
  }
  if (presetKey === 'late-night') {
    // 平日深夜 23:30（包含 Tesla 在內全部進入離峰）
    const delta = dow === 0 ? 1 : dow === 6 ? 2 : 0;
    return new Date(Date.UTC(now.year, now.month - 1, targetDay + delta, 23 - 8, 30, 0));
  }
  if (presetKey === 'weekend') {
    // 調到週六 14:00
    const delta = (6 - dow + 7) % 7;
    return new Date(Date.UTC(now.year, now.month - 1, targetDay + delta, 14 - 8, 0, 0));
  }
  return new Date();
}

export function round1(n) {
  return Math.round(n * 10) / 10;
}
