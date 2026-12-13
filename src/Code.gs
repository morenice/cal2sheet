/**
 * cal2sheet — 개인 캘린더 월간 정리 (Google Apps Script)
 * Google Sheets에 바인딩해 사용한다. 배포/설정 절차는 저장소 README 참고.
 */

// ===== 상수 =====
var SHEET_DETAIL = '월별 상세'; // 상세 헤더/서식 정의 키 + 레거시 탭 정리용. 실제 탭 이름은 detailSheetName_() 참조
var SHEET_WEEKLY = '주별 집계';
var SHEET_MONTHLY = '월별 집계';
var SHEET_QUARTER = '분기 요약';
var SHEET_CATEGORY = '카테고리 집계';
var SHEET_RULES = '분류 규칙';
var SHEET_DASH = '대시보드';
var SHEET_CONFIG = '설정';
var SHEET_RETRO = '회고';
var TZ = 'Asia/Seoul';

// 설정 탭 기본 카테고리 드롭다운 후보 (자유 입력도 허용 — 규칙/설정 탭에 쓰는 문자열이 곧 카테고리)
var DEFAULT_CATEGORIES = ['일', '사이드프로젝트', '학습', '투자', '세금', '금융', '가족', '육아', '여행', '취미', '건강', '관계', '경조사', '생활', '휴식'];

// ===== 순수 함수 (GAS 비의존 — test/pure.test.mjs에서 검증) =====

/** ISO 8601 주차 (월요일 시작). 스크립트 타임존 기준 로컬 날짜로 계산한다. */
function isoWeekNumber(date) {
  var d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  var day = (d.getDay() + 6) % 7; // 월=0 … 일=6
  d.setDate(d.getDate() - day + 3); // 해당 주의 목요일
  var firstThursday = new Date(d.getFullYear(), 0, 4);
  var firstDay = (firstThursday.getDay() + 6) % 7;
  firstThursday.setDate(firstThursday.getDate() - firstDay + 3);
  return 1 + Math.round((d - firstThursday) / (7 * 24 * 3600 * 1000));
}

function durationHours(start, end) {
  return Math.round((end - start) / 3600000 * 10) / 10;
}

function parseYm(s) {
  var m = /^(\d{4})-(\d{2})$/.exec(String(s).trim());
  if (!m) return null;
  var y = +m[1], mo = +m[2];
  if (mo < 1 || mo > 12) return null;
  return { y: y, m: mo };
}

function ymString(y, m) {
  return y + '-' + ('0' + m).slice(-2);
}

function monthRange(ym) {
  var p = parseYm(ym);
  return { start: new Date(p.y, p.m - 1, 1), end: new Date(p.y, p.m, 1) };
}

function prevYm(now) {
  var y = now.getFullYear(), m = now.getMonth(); // 0-based라 m이 곧 전월 번호
  return m === 0 ? ymString(y - 1, 12) : ymString(y, m);
}

function backfillYms(now, n) {
  var list = [];
  var ym = prevYm(now);
  for (var i = 0; i < n; i++) {
    list.unshift(ym);
    var p = parseYm(ym);
    ym = p.m === 1 ? ymString(p.y - 1, 12) : ymString(p.y, p.m - 1);
  }
  return list;
}

/** "2026-Q3" 형식의 분기 문자열을 파싱한다 (q 소문자 허용). 실패 시 null. */
function parseYq(s) {
  var m = /^(\d{4})-[Qq]([1-4])$/.exec(String(s).trim());
  if (!m) return null;
  return { y: +m[1], q: +m[2] };
}

/** 분기를 3개의 연-월 문자열로 전개한다. 예: (2026, 3) → ['2026-07','2026-08','2026-09'] */
function quarterYms(y, q) {
  var first = (q - 1) * 3 + 1;
  return [ymString(y, first), ymString(y, first + 1), ymString(y, first + 2)];
}

/** 연도별 이벤트 탭 이름. 예: 2026 → '2026년 이벤트' */
function detailSheetName_(year) {
  return year + '년 이벤트';
}

/** 연도별 이벤트 탭 이름인지 판별한다. */
function isDetailSheetName_(name) {
  return /^\d{4}년 이벤트$/.test(String(name));
}

/**
 * 분류 결정 규칙 (모든 이벤트 공통, 단일 파이프라인):
 * ① 캘린더 기본 카테고리가 있으면 그것으로 확정 (규칙 미적용)
 * ② 없으면 키워드 규칙을 순서대로 — 첫 매칭 승리 (패턴은 |로 구분된 포함 문자열, 대소문자 무시)
 * ③ 아무것도 없으면 '미분류'
 */
function classifyEvent(title, calDefault, rules) {
  if (calDefault && String(calDefault).trim()) return String(calDefault).trim();
  var t = String(title).toLowerCase();
  for (var i = 0; i < rules.length; i++) {
    var tokens = String(rules[i].pattern).split('|');
    for (var j = 0; j < tokens.length; j++) {
      var tok = tokens[j].trim().toLowerCase();
      if (tok && t.indexOf(tok) !== -1) return rules[i].category;
    }
  }
  return '미분류';
}

/** 제목에 [중요] 태그가 있는지 (위치 무관). */
function isImportant(title) {
  return String(title).indexOf('[중요]') !== -1;
}

/** 수집된 연-월 목록에서 범위·개월 수·누락 달을 요약한다. 빈 목록이면 null. */
function coverageSummary(yms) {
  var seen = {};
  yms.forEach(function (ym) { seen[ym] = true; });
  var uniq = Object.keys(seen).sort();
  if (uniq.length === 0) return null;
  var min = uniq[0], max = uniq[uniq.length - 1];
  var missing = [];
  var cur = min;
  while (cur !== max) {
    var p = parseYm(cur);
    cur = p.m === 12 ? ymString(p.y + 1, 1) : ymString(p.y, p.m + 1);
    if (cur !== max && !seen[cur]) missing.push(cur);
  }
  return { min: min, max: max, count: uniq.length, missing: missing };
}

/**
 * 상세 행 목록을 주별/월별 집계로 변환한다.
 * rows: [{ym: '2026-07', week: '31'(2자리 문자열), calendar, hours, allDay}]
 * 종일 이벤트는 건수에만 포함하고 시간 합계에서 제외한다.
 */
function aggregateRows(rows) {
  // 키는 정렬용으로만 쓰고, 출력 값은 원본 필드에서 꺼낸다 (캘린더 이름에 '|'가 있어도 안전).
  var weekly = {}, monthly = {}, categories = {};
  rows.forEach(function (r) {
    var category = r.category || '미분류';
    var wk = r.ym + '|' + r.week + '|' + r.calendar;
    var mk = r.ym + '|' + r.calendar;
    var ck = r.ym + '|' + category;
    if (!weekly[wk]) weekly[wk] = { ym: r.ym, week: r.week, calendar: r.calendar, count: 0, hours: 0 };
    if (!monthly[mk]) monthly[mk] = { ym: r.ym, calendar: r.calendar, count: 0, hours: 0 };
    if (!categories[ck]) categories[ck] = { ym: r.ym, category: category, count: 0, hours: 0 };
    weekly[wk].count++;
    monthly[mk].count++;
    categories[ck].count++;
    if (!r.allDay) {
      weekly[wk].hours += r.hours;
      monthly[mk].hours += r.hours;
      categories[ck].hours += r.hours;
    }
  });
  var round1 = function (x) { return Math.round(x * 10) / 10; };
  return {
    weekly: Object.keys(weekly).sort().map(function (k) {
      var v = weekly[k];
      return [v.ym, 'W' + v.week, v.calendar, v.count, round1(v.hours)];
    }),
    monthly: Object.keys(monthly).sort().map(function (k) {
      var v = monthly[k];
      return [v.ym, v.calendar, v.count, round1(v.hours)];
    }),
    categories: Object.keys(categories).sort().map(function (k) {
      var v = categories[k];
      return [v.ym, v.category, v.count, round1(v.hours)];
    })
  };
}

/** 지정 기간의 집계·상세 행을 AI에게 붙여넣기 좋은 텍스트로 조립한다. preamble 생략 시 요약 지시문. */
function buildExportText(label, categoryRows, monthlyRows, weeklyRows, detailRows, preamble) {
  var lines = [];
  lines.push(preamble || ('아래는 내 ' + label + ' 캘린더 기록이다. 주요 활동과 시간 배분, 특징을 요약해줘.'));
  lines.push('');
  lines.push('## 카테고리 집계 (건수/시간)');
  lines.push('연-월 | 카테고리 | 건수 | 시간(h)');
  categoryRows.forEach(function (r) { lines.push(r.join(' | ')); });
  lines.push('');
  lines.push('## 월별 집계 (캘린더별 건수/시간)');
  lines.push('연-월 | 캘린더 | 건수 | 시간(h)');
  monthlyRows.forEach(function (r) { lines.push(r.join(' | ')); });
  lines.push('');
  lines.push('## 주별 집계');
  lines.push('연-월 | 주차 | 캘린더 | 건수 | 시간(h)');
  weeklyRows.forEach(function (r) { lines.push(r.join(' | ')); });
  lines.push('');
  lines.push('## 상세 목록');
  lines.push('날짜 | 요일 | 카테고리 | 캘린더 | 제목 | 시간(h) | 종일 | 중요');
  detailRows.forEach(function (r) {
    lines.push([r[2], r[3], r[9], r[4], r[5], r[7], r[8], r[10]].join(' | '));
  });
  return lines.join('\n');
}

/** 기간 입력(YYYY-MM 또는 YYYY-Qn)을 연-월 목록과 표시 라벨로 바꾼다. 형식 오류면 null. */
function parsePeriod_(input) {
  var s = String(input).trim();
  var pq = parseYq(s);
  if (pq) return { months: quarterYms(pq.y, pq.q), label: pq.y + '-Q' + pq.q };
  if (parseYm(s)) return { months: [s], label: s };
  return null;
}

function shiftYm(ym, delta) {
  var p = parseYm(ym);
  var idx = p.y * 12 + (p.m - 1) + delta;
  return ymString(Math.floor(idx / 12), (idx % 12) + 1);
}

/**
 * 회고 탭에 쓸 섹션 블록을 만든다. 쓰기(서식·배치)는 createRetroSheet 담당.
 * o: { label, prevLabel, months, curCats, prevCats, detail, goals }
 *   curCats/prevCats — 카테고리 집계 행 [연-월, 카테고리, 건수, 시간]. prevCats가 비면 직전 기간 미수집으로 본다.
 *   detail — 상세 탭 행(11열). goals — { 카테고리: 월 목표 시간 }, 기간 목표는 월 목표 × 개월 수.
 */
function buildRetroBlocks(o) {
  var round1 = function (x) { return Math.round(x * 10) / 10; };
  var pct = function (x) { return Math.round(x * 100) + '%'; };
  var byDateTime = function (a, b) {
    var ka = String(a[2]) + String(a[6]), kb = String(b[2]) + String(b[6]);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  };
  var eventRow = function (r) {
    return [r[2], r[3], r[9], r[5], r[8] === 'Y' ? '종일' : Number(r[7])];
  };

  var sumCats = function (rows) {
    var m = {};
    rows.forEach(function (r) {
      var c = String(r[1]);
      if (!m[c]) m[c] = { count: 0, hours: 0 };
      m[c].count += Number(r[2]) || 0;
      m[c].hours += Number(r[3]) || 0;
    });
    return m;
  };
  var cur = sumCats(o.curCats);
  var prev = sumCats(o.prevCats);
  var hasPrev = o.prevCats.length > 0;
  var total = 0;
  Object.keys(cur).forEach(function (c) { total += cur[c].hours; });
  var catNames = Object.keys(cur);
  Object.keys(prev).forEach(function (c) { if (!cur[c]) catNames.push(c); });
  var catRows = catNames.map(function (c) {
    var h = cur[c] ? cur[c].hours : 0;
    var n = cur[c] ? cur[c].count : 0;
    var goal = (Number(o.goals[c]) || 0) * o.months.length;
    return [
      c, round1(h), total > 0 ? pct(h / total) : '', n,
      hasPrev ? round1(h - (prev[c] ? prev[c].hours : 0)) : '—',
      goal > 0 ? pct(h / goal) : '',
    ];
  }).sort(function (a, b) { return b[1] - a[1] || b[3] - a[3]; });

  var detail = o.detail.filter(function (r) { return o.months.indexOf(String(r[0])) !== -1; });
  var timed = detail.filter(function (r) { return r[8] !== 'Y'; });

  var important = detail.filter(function (r) { return r[10] === 'Y'; }).sort(byDateTime).map(eventRow);

  var top = timed.slice().sort(function (a, b) {
    return Number(b[7]) - Number(a[7]) || byDateTime(a, b);
  }).slice(0, 10).map(eventRow);

  var weekCat = {}, catTotal = {};
  timed.forEach(function (r) {
    var w = String(r[1]), c = String(r[9]), h = Number(r[7]) || 0;
    if (!weekCat[w]) weekCat[w] = {};
    weekCat[w][c] = (weekCat[w][c] || 0) + h;
    catTotal[c] = (catTotal[c] || 0) + h;
  });
  var weekCats = Object.keys(catTotal).sort(function (a, b) { return catTotal[b] - catTotal[a]; });
  var weekRows = Object.keys(weekCat).sort().map(function (w) {
    var sum = 0;
    var cells = weekCats.map(function (c) {
      var h = weekCat[w][c] || 0;
      sum += h;
      return h ? round1(h) : '';
    });
    return [w].concat(cells, [round1(sum)]);
  });

  var unclassified = detail.filter(function (r) { return r[9] === '미분류'; }).sort(byDateTime)
    .map(function (r) { return [r[2], r[5]]; });

  var eventHeader = ['날짜', '요일', '카테고리', '제목', '시간(h)'];
  return {
    title: o.label + ' 회고 재료 (비교: ' + o.prevLabel + ')',
    blocks: [
      { title: '카테고리별', header: ['카테고리', '시간(h)', '비중', '건수', '직전 대비(h)', '목표 대비'], rows: catRows },
      { title: '[중요] 이벤트', header: eventHeader, rows: important },
      { title: '시간 큰 이벤트 Top 10', header: eventHeader, rows: top },
      { title: '주차별 흐름', header: ['주차'].concat(weekCats, ['합계']), rows: weekRows },
      { title: '미분류', header: ['날짜', '제목'], rows: unclassified },
    ],
  };
}

function escapeHtml_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ===== GAS 의존 코드 (실제 시트에서 검증 — README 체크리스트 참고) =====

var HEADERS = {};
HEADERS[SHEET_DETAIL] = ['연-월', '주차', '날짜', '요일', '캘린더', '이벤트 제목', '시작시각', '소요시간(h)', '종일', '카테고리', '중요'];
HEADERS[SHEET_WEEKLY] = ['연-월', '주차', '캘린더', '건수', '시간(h)'];
HEADERS[SHEET_MONTHLY] = ['연-월', '캘린더', '건수', '시간(h)'];
HEADERS[SHEET_QUARTER] = ['분기', '캘린더', '건수', '시간(h)'];
HEADERS[SHEET_CATEGORY] = ['연-월', '카테고리', '건수', '시간(h)'];
HEADERS[SHEET_RULES] = ['패턴 (|로 구분, 제목 포함 매칭)', '카테고리', '메모'];
HEADERS[SHEET_CONFIG] = ['캘린더 ID', '캘린더 이름', '포함', '기본 카테고리'];

// 분류 규칙 탭 최초 생성 시 시드 (일반 키워드만 — 이름 등 개인 키워드는 시트에서 직접 추가)
var RULE_SEEDS = [
  ['운동회|소아과|유치원|학부모|방학|개학|등교|키즈카페|과학교실|발레|드로잉', '육아', '운동회는 건강(운동)보다 위'],
  ['연말정산', '금융', "개인 캘린더의 환급 일정 — 회사 캘린더는 기본 카테고리 '일'이 먼저 적용"],
  ['멤버스|멤버십|구독|무료 체험', '생활', "'무료 체험'이 여행(체험)에 오탐되는 것 방지"],
  ['여행|축제|체험|나들이|호텔|리조트|공항|항공|페리|KTX|체크인|해수욕장|휴양림|수영장|비치|박물관|생태원|케이블카|캠프', '여행', '가족보다 위: 가족여행은 여행'],
  ['장모님|제사|생신|칠순|어버이날|가족', '가족', ''],
  ['소득세|재산세|주민세|자동차세|양도소득세|세금', '세금', '투자보다 위: 해외주식 양도소득세는 세금'],
  ['퇴직연금|주식|부동산|청약', '투자', ''],
  ['이체|납부|결제|정산|월급|상여|예금|적금|대출|보험|관리비|전기세|수도|가스비|하이패스|은행|실비', '금융', ''],
  ['영화|공연|게임|전시|오페라|콘서트|만화|웹툰|레고|방탈출|취미|음악', '취미', ''],
  ['스터디|강의|세미나|독서|책방|도서관|수업', '학습', "'책' 단독 금지 — 산책·책장 오탐"],
  ['결혼식|장례|돌잔치|부고|조문', '경조사', ''],
  ['러닝|조깅|마라톤|헬스|운동|병원|검진|피부과|탈모|접종|수액', '건강', '아이 진료는 위 육아 규칙이 먼저 잡음'],
  ['목욕탕|찜질방|휴식|산책|낮잠', '휴식', ''],
  ['블로그|멘토링|링크드인|사이드프로젝트', '사이드프로젝트', ''],
  ['점심약속|저녁약속|외식|모임|약속|회식', '관계', "단독 '점심/저녁' 금지 — 오탐"],
  ['월세|전입신고|계약|명의|장판|이사|구매|수리|배송|등록|이마트|트레이더스|다이소|미용실|쿠팡|옥션', '생활', ''],
  ['배터리|요소수|주유|오토큐|외형복원|차량수리|세차|자동차검사|차량검사', '생활', '차량 관리'],
];

// setValues로 쓰는 문자열("2026-05", "09:30", 제목 등)을 시트가 날짜/시각으로 자동 변환하면
// 표시가 깨지고(예: 1899-12-30) 연-월 매칭(멱등성)도 어긋난다. 숫자 열을 제외한 열에 텍스트 서식(@)을 강제한다.
var TEXT_COLS = {};
TEXT_COLS[SHEET_DETAIL] = [1, 2, 3, 4, 5, 6, 7, 9, 10, 11]; // 소요시간(8)만 숫자
TEXT_COLS[SHEET_WEEKLY] = [1, 2, 3];
TEXT_COLS[SHEET_MONTHLY] = [1, 2];
TEXT_COLS[SHEET_CATEGORY] = [1, 2];
TEXT_COLS[SHEET_RULES] = [1, 2, 3];
TEXT_COLS[SHEET_CONFIG] = [1, 2, 4];

// 월별 집계의 연-월을 분기 키(2026-Q3)로 바꿔 캘린더별 합산.
// FILTER로 빈 행을 먼저 제거하고, 라벨을 전부 비워 QUERY 헤더 행을 억제한다.
var QUARTER_FORMULA =
  '=IFERROR(QUERY({ARRAYFORMULA(LEFT(FILTER(\'월별 집계\'!A2:A,\'월별 집계\'!A2:A<>""),4)&"-Q"&' +
  'ROUNDUP(VALUE(MID(FILTER(\'월별 집계\'!A2:A,\'월별 집계\'!A2:A<>""),6,2))/3)),' +
  'FILTER(\'월별 집계\'!B2:D,\'월별 집계\'!A2:A<>"")},' +
  '"select Col1, Col2, sum(Col3), sum(Col4) ' +
  'group by Col1, Col2 order by Col1 desc, Col2 ' +
  'label Col1 \'\', Col2 \'\', sum(Col3) \'\', sum(Col4) \'\'",0),"")';

var setupDone_ = false;
function setupSheets_() {
  if (setupDone_) return;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  [SHEET_WEEKLY, SHEET_MONTHLY, SHEET_QUARTER, SHEET_CATEGORY, SHEET_RULES, SHEET_CONFIG].forEach(function (name) {
    var sh = ss.getSheetByName(name) || ss.insertSheet(name);
    var headers = HEADERS[name];
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    (TEXT_COLS[name] || []).forEach(function (col) {
      sh.getRange(1, col, sh.getMaxRows(), 1).setNumberFormat('@');
    });
  });
  if (Session.getScriptTimeZone() !== TZ) {
    throw new Error('Apps Script 프로젝트 시간대를 ' + TZ + '(으)로 설정하세요. 현재: ' + Session.getScriptTimeZone() + ' (프로젝트 설정 ⚙️ > 시간대)');
  }
  var q = ss.getSheetByName(SHEET_QUARTER);
  if (!q.getRange('A2').getFormula()) q.getRange('A2').setFormula(QUARTER_FORMULA);
  q.getRange(2, 3, q.getMaxRows() - 1, 2).setNumberFormat('0.#'); // sum() 부동소수점 표시 방지
  var rules = ss.getSheetByName(SHEET_RULES);
  if (rules.getLastRow() < 2) {
    rules.getRange(2, 1, RULE_SEEDS.length, 3).setValues(RULE_SEEDS); // 최초 1회만 시드
  }
  var cfg = ss.getSheetByName(SHEET_CONFIG);
  cfg.getRange(2, 4, cfg.getMaxRows() - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(DEFAULT_CATEGORIES, true).setAllowInvalid(true).build());
  setupDone_ = true;
}

/** 연도별 이벤트 탭('YYYY년 이벤트')을 가져오거나, 없으면 헤더·텍스트 서식과 함께 생성한다. */
function detailSheet_(year) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var name = detailSheetName_(year);
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    var headers = HEADERS[SHEET_DETAIL];
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    TEXT_COLS[SHEET_DETAIL].forEach(function (col) {
      sh.getRange(1, col, sh.getMaxRows(), 1).setNumberFormat('@');
    });
  }
  return sh;
}

/** 시트 이름을 헤더 정의로 매핑한다. 연도별 이벤트 탭('2026년 이벤트')은 상세 헤더를 쓴다. */
function headersFor_(name) {
  return HEADERS[name] || (isDetailSheetName_(name) ? HEADERS[SHEET_DETAIL] : null);
}

function refreshCalendarList() {
  setupSheets_();
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CONFIG);
  var existing = {};
  var last = sh.getLastRow();
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, 4).getValues().forEach(function (r) {
      if (r[0]) existing[r[0]] = { included: r[2] === true, category: r[3] || '' };
    });
  }
  var rows = CalendarApp.getAllCalendars().map(function (cal) {
    var id = cal.getId();
    var prev = existing[id];
    var included = prev ? prev.included : cal.isOwnedByMe();
    return [id, cal.getName(), included, prev ? prev.category : ''];
  });
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, 4).clearContent();
    sh.getRange(2, 3, last - 1, 1).removeCheckboxes();
  }
  if (rows.length === 0) return;
  sh.getRange(2, 3, rows.length, 1).insertCheckboxes();
  sh.getRange(2, 1, rows.length, 4).setValues(rows);
}

function getSelectedCalendars_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CONFIG);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues()
    .filter(function (r) { return r[0] && r[2] === true; })
    .map(function (r) { return { id: r[0], name: r[1], category: String(r[3] || '') }; });
}

/** 분류 규칙 탭을 읽는다. 행 순서 = 우선순위. */
function readRules_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RULES);
  return readDataRows_(sh)
    .filter(function (r) { return r[0] && r[1]; })
    .map(function (r) { return { pattern: String(r[0]), category: String(r[1]) }; });
}

function writeLog_(ym, count, error) {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CONFIG);
  if (!sh) return;
  sh.getRange(1, 5, 4, 2).setValues([
    ['마지막 실행', Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm')],
    ['처리 연-월', ym || ''],
    ['이벤트 건수', count == null ? '' : count],
    ['오류', error || ''],
  ]);
}

/** 월별 집계 A열에서 수집된 연-월 목록을 읽어 설정 탭 E6:F8에 수집 현황을 기록한다. */
function writeCoverage_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_MONTHLY);
  var cfg = ss.getSheetByName(SHEET_CONFIG);
  if (!sh || !cfg) return;
  var last = sh.getLastRow();
  var yms = last >= 2
    ? sh.getRange(2, 1, last - 1, 1).getValues().map(function (r) { return String(r[0]); }).filter(Boolean)
    : [];
  var c = coverageSummary(yms);
  cfg.getRange(6, 5, 3, 2).setValues([
    ['수집 범위', c ? c.min + ' ~ ' + c.max : '없음'],
    ['수집 개월 수', c ? c.count : 0],
    ['누락 달', c && c.missing.length ? c.missing.join(', ') : '없음'],
  ]);
}

/** 대상 연-월(ym)의 이벤트를 수집해 상세/주별/월별 탭에 기록한다. 재실행 시 해당 연-월을 갈아끼운다(멱등). */
function processMonth_(ym) {
  if (!parseYm(ym)) throw new Error('연-월 형식 오류: ' + ym);
  setupSheets_();
  var cals = getSelectedCalendars_();
  if (cals.length === 0) {
    throw new Error('설정 탭에서 포함할 캘린더를 선택하세요. (메뉴 > 캘린더 목록 갱신 후 체크)');
  }
  var rules = readRules_();
  var range = monthRange(ym);
  var detail = [];
  var aggInput = [];
  cals.forEach(function (c) {
    var cal = CalendarApp.getCalendarById(c.id);
    if (!cal) return;
    cal.getEvents(range.start, range.end).forEach(function (ev) {
      var start = ev.getStartTime();
      // getEvents는 기간에 걸친 이벤트도 반환하므로, 시작 시각 기준으로 귀속시켜 중복 집계를 막는다.
      if (start < range.start || start >= range.end) return;
      var title = ev.getTitle();
      var allDay = ev.isAllDayEvent();
      var hours = allDay ? 0 : durationHours(start, ev.getEndTime());
      var week = ('0' + isoWeekNumber(start)).slice(-2);
      var category = classifyEvent(title, c.category, rules);
      detail.push([
        ym, 'W' + week,
        Utilities.formatDate(start, TZ, 'yyyy-MM-dd'),
        Utilities.formatDate(start, TZ, 'EEE'),
        c.name, title,
        allDay ? '' : Utilities.formatDate(start, TZ, 'HH:mm'),
        hours, allDay ? 'Y' : '',
        category, isImportant(title) ? 'Y' : '',
      ]);
      aggInput.push({ ym: ym, week: week, calendar: c.name, category: category, hours: hours, allDay: allDay });
    });
  });
  detail.sort(function (a, b) {
    var ka = a[2] + a[6], kb = b[2] + b[6];
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  var agg = aggregateRows(aggInput);
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  replaceYmRows_(detailSheet_(parseYm(ym).y), ym, detail);
  replaceYmRows_(ss.getSheetByName(SHEET_WEEKLY), ym, agg.weekly);
  replaceYmRows_(ss.getSheetByName(SHEET_MONTHLY), ym, agg.monthly);
  replaceYmRows_(ss.getSheetByName(SHEET_CATEGORY), ym, agg.categories);
  writeLog_(ym, detail.length, '');
  writeCoverage_();
  return detail.length;
}

/** 시트에서 연-월(A열)이 ym인 기존 행을 제거하고 newRows를 합쳐 연-월 순으로 다시 쓴다. */
function replaceYmRows_(sh, ym, newRows) {
  var lastRow = sh.getLastRow();
  var width = headersFor_(sh.getName()).length;
  var keep = [];
  if (lastRow >= 2) {
    keep = sh.getRange(2, 1, lastRow - 1, width).getValues().filter(function (r) {
      return String(r[0]) !== ym && r.join('') !== '';
    });
    sh.getRange(2, 1, lastRow - 1, width).clearContent();
  }
  var all = keep.concat(newRows);
  // 최신 우선(내림차순) 정렬 — 사용자가 수동 정렬할 필요 없게 항상 최신 달·날짜가 맨 위.
  // 같은 날짜 안에서는 stable sort(ES2019+/V8) 특성으로 시간 오름차순(아침→저녁)이 보존된다.
  all.sort(function (a, b) {
    var ka = String(a[0]) + String(a[1]) + String(a[2]);
    var kb = String(b[0]) + String(b[1]) + String(b[2]);
    return ka < kb ? 1 : ka > kb ? -1 : 0;
  });
  if (all.length) sh.getRange(2, 1, all.length, width).setValues(all);
}

// ===== UI 레이어: 메뉴, 수동 실행, 백필, 트리거 =====

/** 메뉴 실행 공통 래퍼: 오류를 GAS 기본 오류창 대신 안내 alert로 보여준다. */
function runWithAlert_(fn) {
  try {
    fn();
  } catch (e) {
    SpreadsheetApp.getUi().alert('오류', String((e && e.message) || e), SpreadsheetApp.getUi().ButtonSet.OK);
  }
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('📅 캘린더 연동')
    .addItem('지난달 수집', 'runLastMonth')
    .addItem('특정 월 수집…', 'runSpecificMonth')
    .addItem('특정 분기 수집…', 'runSpecificQuarter')
    .addItem('과거 N개월 수집(백필)…', 'runBackfill')
    .addItem('AI 요약 내보내기…', 'exportForAI')
    .addItem('회고 내보내기…', 'exportRetro')
    .addItem('회고 탭 만들기…', 'createRetroSheet')
    .addSeparator()
    .addItem('캘린더 목록 갱신', 'refreshCalendarList')
    .addItem('수집 현황 갱신', 'refreshCoverage')
    .addItem('대시보드 생성', 'createDashboard')
    .addItem('데이터 초기화…', 'resetData')
    .addSeparator()
    .addItem('매월 자동 수집 켜기', 'installTrigger')
    .addItem('매월 자동 수집 끄기', 'disableTrigger')
    .addToUi();
}

function runLastMonth() {
  runWithAlert_(function () {
    var ym = prevYm(new Date());
    var n = processMonth_(ym);
    SpreadsheetApp.getUi().alert(ym + ' 처리 완료 (' + n + '건)');
  });
}

function runSpecificMonth() {
  runWithAlert_(function () {
    var ui = SpreadsheetApp.getUi();
    var res = ui.prompt('특정 월 수집', '수집할 연-월 (예: 2026-07)', ui.ButtonSet.OK_CANCEL);
    if (res.getSelectedButton() !== ui.Button.OK) return;
    var ym = res.getResponseText().trim();
    if (!parseYm(ym)) { ui.alert('형식 오류입니다. 예: 2026-07'); return; }
    var n = processMonth_(ym);
    ui.alert(ym + ' 처리 완료 (' + n + '건)');
  });
}

function runSpecificQuarter() {
  runWithAlert_(function () {
    var ui = SpreadsheetApp.getUi();
    var res = ui.prompt('특정 분기 수집', '수집할 분기 (예: 2026-Q3)', ui.ButtonSet.OK_CANCEL);
    if (res.getSelectedButton() !== ui.Button.OK) return;
    var pq = parseYq(res.getResponseText());
    if (!pq) { ui.alert('형식 오류입니다. 예: 2026-Q3'); return; }
    var total = 0;
    quarterYms(pq.y, pq.q).forEach(function (ym) { total += processMonth_(ym); });
    ui.alert(pq.y + '-Q' + pq.q + ' 처리 완료 (' + total + '건)');
  });
}

function runBackfill() {
  runWithAlert_(function () {
    var ui = SpreadsheetApp.getUi();
    var res = ui.prompt('과거 N개월 수집(백필)', '지난달부터 거슬러 올라갈 개월 수 (1~36)', ui.ButtonSet.OK_CANCEL);
    if (res.getSelectedButton() !== ui.Button.OK) return;
    var n = parseInt(res.getResponseText().trim(), 10);
    if (!(n >= 1 && n <= 36)) { ui.alert('1~36 사이 숫자를 입력하세요.'); return; }
    var startedAt = Date.now(), done = 0, total = 0;
    var yms = backfillYms(new Date(), n);
    for (var i = 0; i < yms.length; i++) {
      if (Date.now() - startedAt > 4.5 * 60 * 1000) break; // GAS 실행 제한(6분) 여유 확보
      total += processMonth_(yms[i]);
      done++;
    }
    ui.alert(done + '/' + n + '개월 백필 완료 (총 ' + total + '건)' +
      (done < n ? '\n실행 시간 제한으로 중단되었습니다. 다시 실행하면 이어서 처리됩니다(멱등).' : ''));
  });
}

/** 시트의 2행 이하 데이터 행을 읽는다 (시트가 없거나 비어 있으면 빈 배열). */
function readDataRows_(sh) {
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues();
}

function exportForAI() {
  exportPeriod_('AI 요약용 내보내기', function (label) {
    return '아래는 내 ' + label + ' 캘린더 기록이다. 주요 활동과 시간 배분, 특징을 요약해줘.';
  });
}

function exportRetro() {
  exportPeriod_('회고 내보내기', function (label) {
    return '아래는 내 ' + label + ' 캘린더 기록이다. ✍️ 주요 이벤트 / 👍 좋았던 점 / 😫 아쉬운 점 ' +
      '형식으로 회고 초안을 작성해줘. 주요 이벤트는 [중요] 표시와 소요 시간이 큰 이벤트를 우선하고, ' +
      '좋았던 점/아쉬운 점은 시간 배분(카테고리 비중)을 근거로 추정하되 단정하지 말 것.';
  });
}

/** 기간 입력 → 집계·상세 읽기 → 프리앰블 포함 텍스트를 복사용 다이얼로그로 표시하는 공용 흐름. */
function exportPeriod_(dialogTitle, preambleFn) {
  runWithAlert_(function () {
    var ui = SpreadsheetApp.getUi();
    var res = ui.prompt(dialogTitle, '기간 (예: 2026-07 또는 2026-Q3)', ui.ButtonSet.OK_CANCEL);
    if (res.getSelectedButton() !== ui.Button.OK) return;
    var period = parsePeriod_(res.getResponseText());
    if (!period) {
      ui.alert('형식 오류입니다. 예: 2026-07 또는 2026-Q3');
      return;
    }
    var months = period.months, label = period.label;
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var inMonths = function (r) { return months.indexOf(String(r[0])) !== -1; };
    var monthly = readDataRows_(ss.getSheetByName(SHEET_MONTHLY)).filter(inMonths);
    if (monthly.length === 0) {
      ui.alert(label + ' 데이터가 없습니다. 먼저 해당 기간을 수집하세요.');
      return;
    }
    var weekly = readDataRows_(ss.getSheetByName(SHEET_WEEKLY)).filter(inMonths);
    var categories = readDataRows_(ss.getSheetByName(SHEET_CATEGORY)).filter(inMonths);
    var year = parseYm(months[0]).y;
    var detail = readDataRows_(ss.getSheetByName(detailSheetName_(year))).filter(inMonths);
    var text = buildExportText(label, categories, monthly, weekly, detail, preambleFn(label));
    var html = HtmlService.createHtmlOutput(
      '<textarea readonly onclick="this.select()" style="width:100%;height:340px;white-space:pre;font-family:monospace;font-size:12px;">' +
      escapeHtml_(text) +
      '</textarea><p style="font-family:sans-serif;font-size:12px;color:#555;">클릭하면 전체 선택됩니다. ⌘C로 복사해 AI에게 붙여넣으세요.</p>'
    ).setWidth(680).setHeight(430);
    ui.showModalDialog(html, label + ' — ' + dialogTitle);
  });
}

/**
 * 기간을 받아 회고 탭을 통째로 다시 쓴다 (읽기 전용 재료 — 사용자 입력은 보존되지 않음).
 * 문자열이 섞인 열은 '@' 서식을 먼저 지정해 날짜·제목 자동 변환을 막는다 (숫자만 있는 열은 자동 서식 유지).
 */
function createRetroSheet() {
  runWithAlert_(function () {
    var ui = SpreadsheetApp.getUi();
    var res = ui.prompt('회고 탭 만들기', '기간 (예: 2026-11 또는 2026-Q4)', ui.ButtonSet.OK_CANCEL);
    if (res.getSelectedButton() !== ui.Button.OK) return;
    var period = parsePeriod_(res.getResponseText());
    if (!period) {
      ui.alert('형식 오류입니다. 예: 2026-11 또는 2026-Q4');
      return;
    }
    var months = period.months;
    var prevMonths = months.map(function (ym) { return shiftYm(ym, -months.length); });
    var p0 = parseYm(prevMonths[0]);
    var prevLabel = months.length === 3 ? p0.y + '-Q' + ((p0.m - 1) / 3 + 1) : prevMonths[0];

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var cats = readDataRows_(ss.getSheetByName(SHEET_CATEGORY));
    var inList = function (list) { return function (r) { return list.indexOf(String(r[0])) !== -1; }; };
    var curCats = cats.filter(inList(months));
    if (curCats.length === 0) {
      ui.alert(period.label + ' 데이터가 없습니다. 먼저 해당 기간을 수집하세요.');
      return;
    }
    var goals = {};
    var dash = ss.getSheetByName(SHEET_DASH);
    if (dash) {
      dash.getRange('N2:O31').getValues().forEach(function (r) {
        if (r[0] !== '' && typeof r[1] === 'number' && r[1] > 0) goals[String(r[0])] = r[1];
      });
    }
    var out = buildRetroBlocks({
      label: period.label, prevLabel: prevLabel, months: months,
      curCats: curCats, prevCats: cats.filter(inList(prevMonths)),
      detail: readDataRows_(ss.getSheetByName(detailSheetName_(parseYm(months[0]).y))),
      goals: goals,
    });

    var sh = ss.getSheetByName(SHEET_RETRO);
    if (sh) sh.clear();
    else sh = ss.insertSheet(SHEET_RETRO, ss.getNumSheets());
    sh.getRange('A1').setValue(out.title).setFontWeight('bold').setFontSize(14);
    sh.getRange('A2').setNumberFormat('@')
      .setValue('생성 ' + Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm') + ' · 실행할 때마다 새로 덮어씀')
      .setFontColor('#888888');
    var row = 4;
    out.blocks.forEach(function (b) {
      var width = b.header.length;
      sh.getRange(row, 1).setValue(b.title).setFontWeight('bold').setFontSize(11);
      sh.getRange(row + 1, 1, 1, width).setNumberFormat('@').setValues([b.header])
        .setFontWeight('bold').setBackground('#f3f3f3');
      if (b.rows.length === 0) {
        sh.getRange(row + 2, 1).setValue('(없음)').setFontColor('#888888');
        row += 4;
        return;
      }
      for (var c = 0; c < width; c++) {
        var allNumbers = b.rows.every(function (r) { return r[c] === '' || typeof r[c] === 'number'; });
        if (!allNumbers) sh.getRange(row + 2, c + 1, b.rows.length, 1).setNumberFormat('@');
      }
      sh.getRange(row + 2, 1, b.rows.length, width).setValues(b.rows);
      row += b.rows.length + 3;
    });
    [110, 70, 80, 320, 90, 80].forEach(function (w, i) { sh.setColumnWidth(i + 1, w); });
    ss.setActiveSheet(sh);
  });
}

function refreshCoverage() {
  setupSheets_();
  writeCoverage_();
  SpreadsheetApp.getUi().alert('설정 탭(E6:F8)에 수집 현황을 갱신했습니다.');
}

/** 수집 데이터 전체 삭제: 연도별 상세 탭은 삭제, 집계 탭은 데이터 행만 비움. 설정(캘린더 선택)은 유지. */
function resetData() {
  var ui = SpreadsheetApp.getUi();
  var res = ui.alert('데이터 초기화',
    '수집된 데이터를 모두 삭제합니다.\n- 연도별 이벤트 탭(YYYY년 이벤트)·회고 탭 삭제\n- 주별/월별/카테고리 집계 데이터 행 삭제 (분기 요약은 수식이라 자동 반영)\n- 설정 탭의 캘린더 선택·기본 카테고리, 분류 규칙은 유지\n\n계속할까요?',
    ui.ButtonSet.YES_NO);
  if (res !== ui.Button.YES) return;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ss.getSheets().forEach(function (sh) {
    var name = sh.getName();
    // 현행(YYYY년 이벤트) + 레거시(월별 상세*) 탭 모두 정리
    if (isDetailSheetName_(name) || name === SHEET_DETAIL || name.indexOf(SHEET_DETAIL + ' ') === 0 ||
      name === SHEET_RETRO) ss.deleteSheet(sh);
  });
  [SHEET_WEEKLY, SHEET_MONTHLY, SHEET_CATEGORY].forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (sh && sh.getLastRow() >= 2) {
      sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).clearContent();
    }
  });
  var cfg = ss.getSheetByName(SHEET_CONFIG);
  if (cfg) cfg.getRange(1, 5, 8, 2).clearContent(); // 실행 로그(E1:F4) + 수집 현황(E6:F8)
  writeCoverage_();
  ui.alert('초기화 완료. 백필 또는 지난달 수집으로 다시 수집할 수 있습니다.');
}

/**
 * 대시보드 탭 1회 생성 (옵트인 — setupSheets_에 포함하지 않아 기존 시트에 영향 없음).
 * 차트 소스는 카테고리 집계 탭의 QUERY 피벗(화면 밖 AA열~)이라 데이터가 늘면 자동 갱신된다.
 * 이미 존재하면 건너뛴다 — 사용자가 차트를 손본 것을 덮어쓰지 않기 위함.
 */
function createDashboard() {
  runWithAlert_(function () {
    var ui = SpreadsheetApp.getUi();
    setupSheets_();
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    if (ss.getSheetByName(SHEET_DASH)) {
      ui.alert('대시보드 탭이 이미 있습니다. 처음부터 다시 만들려면 탭을 삭제한 뒤 재실행하세요.');
      return;
    }
    var cat = ss.getSheetByName(SHEET_CATEGORY);
    if (!cat || cat.getLastRow() < 2) {
      ui.alert('카테고리 집계 데이터가 없습니다. 먼저 수집(백필)을 실행하세요.');
      return;
    }
    var sh = ss.insertSheet(SHEET_DASH);
    if (sh.getMaxColumns() < 74) sh.insertColumnsAfter(sh.getMaxColumns(), 74 - sh.getMaxColumns());

    // ── 차트 소스 헬퍼 표 (생성 후 열 숨김 처리)
    // AA(27)~: 월×카테고리 피벗 — 카테고리 34개까지 여유(AA~BI), 그 뒤 블록과 충돌 없음
    sh.getRange('AA1').setFormula(
      '=QUERY(\'카테고리 집계\'!A2:D,"select A, sum(D) group by A pivot B label A \'연-월\'",0)');
    // BK(63)~: 카테고리별 누적 시간
    sh.getRange('BK1').setFormula(
      '=QUERY(\'카테고리 집계\'!A2:D,"select B, sum(D) group by B order by sum(D) desc label B \'카테고리\', sum(D) \'시간(h)\'",0)');
    // BN(66)~: 월별 총 시간 + 미분류 시간
    sh.getRange('BN1').setFormula(
      '=QUERY(\'카테고리 집계\'!A2:D,"select A, sum(D) group by A label A \'연-월\', sum(D) \'총 시간(h)\'",0)');
    sh.getRange('BP1').setValue('미분류 시간(h)');
    sh.getRange('BP2').setFormula(
      '=ARRAYFORMULA(IF(BN2:BN="",,SUMIF(\'카테고리 집계\'!A:A&\'카테고리 집계\'!B:B, BN2:BN&"미분류", \'카테고리 집계\'!D:D)))');
    // BR(70)/BS(71): 기준 월(최신 수집 월)·전월 — KPI/목표 수식이 참조
    sh.getRange('BR1').setValue('기준 월');
    sh.getRange('BR2').setFormula(
      '=IFERROR(INDEX(SORTN(UNIQUE(FILTER(\'카테고리 집계\'!A2:A,\'카테고리 집계\'!A2:A<>"")),1,0,1,FALSE),1),"")');
    sh.getRange('BS1').setValue('전월');
    sh.getRange('BS2').setFormula(
      '=IFERROR(INDEX(SORTN(UNIQUE(FILTER(\'카테고리 집계\'!A2:A,\'카테고리 집계\'!A2:A<>"")),2,0,1,FALSE),2),"")');
    // BU(73)~: 주차별 총 시간
    sh.getRange('BU1').setFormula(
      '=QUERY({ARRAYFORMULA(FILTER(\'주별 집계\'!A2:A,\'주별 집계\'!A2:A<>"")&" "&FILTER(\'주별 집계\'!B2:B,\'주별 집계\'!A2:A<>"")),' +
      'FILTER(\'주별 집계\'!E2:E,\'주별 집계\'!A2:A<>"")},' +
      '"select Col1, sum(Col2) group by Col1 order by Col1 label Col1 \'주\', sum(Col2) \'시간(h)\'",0)');

    // ── KPI 카드 (1~2행)
    var TOTAL_H = 'SUMIF(\'카테고리 집계\'!A:A,$BR$2,\'카테고리 집계\'!D:D)';
    var kpi = [
      ['B', '기준 월', '=$BR$2'],
      ['D', '총 시간(h)', '=IF($BR$2="","",ROUND(' + TOTAL_H + ',1))'],
      ['F', '전월 대비(h)', '=IF($BS$2="","",ROUND(' + TOTAL_H + '-SUMIF(\'카테고리 집계\'!A:A,$BS$2,\'카테고리 집계\'!D:D),1))'],
      ['H', '일 비중(%)', '=IF($BR$2="","",IFERROR(ROUND(SUMIFS(\'카테고리 집계\'!D:D,\'카테고리 집계\'!A:A,$BR$2,\'카테고리 집계\'!B:B,"일")/' + TOTAL_H + '*100)&"%",""))'],
      ['J', '미분류율(%)', '=IF($BR$2="","",IFERROR(ROUND(SUMIFS(\'카테고리 집계\'!D:D,\'카테고리 집계\'!A:A,$BR$2,\'카테고리 집계\'!B:B,"미분류")/' + TOTAL_H + '*100)&"%",""))'],
    ];
    kpi.forEach(function (k) {
      sh.getRange(k[0] + '1').setValue(k[1]).setFontWeight('bold').setFontColor('#666666');
      sh.getRange(k[0] + '2').setFormula(k[2]).setFontSize(18).setFontWeight('bold');
    });

    // ── 목표 대비 실제 (N열 표, 30칸 — 사용자가 월 목표(h)를 O열에 입력)
    sh.getRange('N1:Q1').setValues([['카테고리', '월 목표(h)', '실제(기준 월)', '달성률']]).setFontWeight('bold');
    sh.getRange(2, 14, DEFAULT_CATEGORIES.length, 1)
      .setValues(DEFAULT_CATEGORIES.map(function (c) { return [c]; }));
    sh.getRange('P2').setFormula(
      '=ARRAYFORMULA(IF(N2:N31="",,SUMIF(\'카테고리 집계\'!A:A&\'카테고리 집계\'!B:B,$BR$2&N2:N31,\'카테고리 집계\'!D:D)))');
    sh.getRange('Q2').setFormula(
      '=ARRAYFORMULA(IF((N2:N31="")+(O2:O31=""),,IF(O2:O31=0,,ROUND(P2:P31/O2:O31*100)&"%")))');
    SpreadsheetApp.flush();

    // setNumHeaders(1): 첫 행을 헤더로 — 없으면 헤더가 데이터로 그려지고 범례에 카테고리 이름이 사라진다
    sh.insertChart(sh.newChart().setChartType(Charts.ChartType.COLUMN)
      .addRange(sh.getRange('AA1:BI1000')).setNumHeaders(1)
      .setOption('isStacked', true)
      .setOption('useFirstColumnAsDomain', true)
      .setOption('title', '월별 카테고리 시간 (h)')
      .setOption('width', 640).setOption('height', 340)
      .setPosition(4, 1, 0, 0).build());
    sh.insertChart(sh.newChart().setChartType(Charts.ChartType.COLUMN)
      .addRange(sh.getRange('AA1:BI1000')).setNumHeaders(1)
      .setOption('isStacked', 'percent')
      .setOption('useFirstColumnAsDomain', true)
      .setOption('title', '월별 카테고리 비중 (%)')
      .setOption('width', 640).setOption('height', 340)
      .setPosition(22, 1, 0, 0).build());
    sh.insertChart(sh.newChart().setChartType(Charts.ChartType.COLUMN)
      .addRange(sh.getRange('N1:P31')).setNumHeaders(1)
      .setOption('title', '목표 대비 실제 (기준 월, h) — 목표는 O열에 입력')
      .setOption('width', 640).setOption('height', 340)
      .setPosition(40, 1, 0, 0).build());
    sh.insertChart(sh.newChart().setChartType(Charts.ChartType.BAR)
      .addRange(sh.getRange('BK1:BL40')).setNumHeaders(1)
      .setOption('title', '카테고리별 누적 시간 (h)')
      .setOption('width', 640).setOption('height', 340)
      .setPosition(58, 1, 0, 0).build());
    sh.insertChart(sh.newChart().setChartType(Charts.ChartType.LINE)
      .addRange(sh.getRange('BN1:BP1000')).setNumHeaders(1)
      .setOption('title', '월별 총 시간 vs 미분류 시간 (h)')
      .setOption('width', 640).setOption('height', 340)
      .setPosition(76, 1, 0, 0).build());
    sh.insertChart(sh.newChart().setChartType(Charts.ChartType.LINE)
      .addRange(sh.getRange('BU1:BV1000')).setNumHeaders(1)
      .setOption('title', '주차별 총 시간 (h)')
      .setOption('width', 640).setOption('height', 340)
      .setPosition(94, 1, 0, 0).build());

    // 헬퍼 열(AA~BV) 숨김 — 수식·차트는 숨겨진 열에서도 정상 동작
    sh.hideColumns(27, 48);
    ui.alert('대시보드 탭이 생성되었습니다 (KPI 카드 + 차트 6종).\n목표 대비 실제 차트는 N열 표의 "월 목표(h)"를 입력하면 채워집니다.');
  });
}

function installTrigger() {
  removeTrigger();
  ScriptApp.newTrigger('monthlyTrigger').timeBased().onMonthDay(1).atHour(4).create();
  SpreadsheetApp.getUi().alert('매월 1일 04~05시(Asia/Seoul)에 전월분이 자동 수집됩니다.');
}

function removeTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'monthlyTrigger') ScriptApp.deleteTrigger(t);
  });
}

function disableTrigger() {
  removeTrigger();
  SpreadsheetApp.getUi().alert('매월 자동 수집이 해제되었습니다.');
}

/** 시간 기반 트리거 진입점. UI 사용 불가 컨텍스트이므로 오류는 설정 탭 로그에 남긴다. */
function monthlyTrigger() {
  var ym = prevYm(new Date());
  try {
    processMonth_(ym);
  } catch (e) {
    writeLog_(ym, null, String((e && e.message) || e));
  }
}
