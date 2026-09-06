import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Code.gs는 모듈이 아니므로 통째로 파싱해서 순수 함수만 꺼낸다.
// GAS 전역(SpreadsheetApp 등)은 함수 본문 안에서만 참조되므로 파싱은 안전하다.
const src = readFileSync(new URL('../src/Code.gs', import.meta.url), 'utf8');
const lib = new Function(src + `
  return { isoWeekNumber, durationHours, parseYm, ymString, monthRange, prevYm, backfillYms, aggregateRows, parseYq, quarterYms, coverageSummary, buildExportText, escapeHtml_, classifyEvent, isImportant, detailSheetName_, isDetailSheetName_ };
`)();

test('isoWeekNumber: 2026-01-01(목)은 W1', () => {
  assert.equal(lib.isoWeekNumber(new Date(2026, 0, 1)), 1);
});

test('isoWeekNumber: 2026-08-10(월)은 W33', () => {
  assert.equal(lib.isoWeekNumber(new Date(2026, 7, 10)), 33);
});

test('isoWeekNumber: 월 경계에 걸친 주 — 8/31과 9/1은 같은 W36 (각자의 달에 귀속)', () => {
  assert.equal(lib.isoWeekNumber(new Date(2026, 7, 31)), 36);
  assert.equal(lib.isoWeekNumber(new Date(2026, 8, 1)), 36);
});

test('durationHours: 90분은 1.5h, 소수 1자리 반올림', () => {
  assert.equal(lib.durationHours(new Date(2026, 6, 1, 10, 0), new Date(2026, 6, 1, 11, 30)), 1.5);
  assert.equal(lib.durationHours(new Date(2026, 6, 1, 10, 0), new Date(2026, 6, 1, 10, 20)), 0.3);
});

test('parseYm: 정상/비정상 입력', () => {
  assert.deepEqual(lib.parseYm('2026-07'), { y: 2026, m: 7 });
  assert.equal(lib.parseYm('2026-13'), null);
  assert.equal(lib.parseYm('202607'), null);
  assert.equal(lib.parseYm(''), null);
});

test('ymString: 0 패딩', () => {
  assert.equal(lib.ymString(2026, 7), '2026-07');
  assert.equal(lib.ymString(2026, 12), '2026-12');
});

test('monthRange: 월초~익월초, 연말 경계 포함', () => {
  const r = lib.monthRange('2026-07');
  assert.equal(r.start.getTime(), new Date(2026, 6, 1).getTime());
  assert.equal(r.end.getTime(), new Date(2026, 7, 1).getTime());
  const dec = lib.monthRange('2026-12');
  assert.equal(dec.end.getTime(), new Date(2027, 0, 1).getTime());
});

test('prevYm: 전월, 1월이면 전년 12월', () => {
  assert.equal(lib.prevYm(new Date(2026, 7, 10)), '2026-07');
  assert.equal(lib.prevYm(new Date(2026, 0, 15)), '2025-12');
});

test('backfillYms: 오래된 달부터, 연 경계 넘어감', () => {
  assert.deepEqual(lib.backfillYms(new Date(2026, 7, 10), 3), ['2026-05', '2026-06', '2026-07']);
  assert.deepEqual(lib.backfillYms(new Date(2026, 1, 10), 3), ['2025-11', '2025-12', '2026-01']);
});

test('aggregateRows: 주별/월별 집계, 종일은 건수만 포함하고 시간 제외', () => {
  const rows = [
    { ym: '2026-07', week: '31', calendar: '운동', hours: 1.5, allDay: false },
    { ym: '2026-07', week: '31', calendar: '운동', hours: 1.0, allDay: false },
    { ym: '2026-07', week: '32', calendar: '운동', hours: 2.0, allDay: false },
    { ym: '2026-07', week: '31', calendar: '여행', hours: 0, allDay: true },
  ];
  const agg = lib.aggregateRows(rows);
  assert.deepEqual(agg.weekly, [
    ['2026-07', 'W31', '여행', 1, 0],
    ['2026-07', 'W31', '운동', 2, 2.5],
    ['2026-07', 'W32', '운동', 1, 2],
  ]);
  assert.deepEqual(agg.monthly, [
    ['2026-07', '여행', 1, 0],
    ['2026-07', '운동', 3, 4.5],
  ]);
});

test('aggregateRows: 빈 입력은 빈 결과', () => {
  assert.deepEqual(lib.aggregateRows([]), { weekly: [], monthly: [], categories: [] });
});

test('parseYq: 정상/비정상 입력, 소문자 q 허용', () => {
  assert.deepEqual(lib.parseYq('2026-Q3'), { y: 2026, q: 3 });
  assert.deepEqual(lib.parseYq('2026-q1'), { y: 2026, q: 1 });
  assert.equal(lib.parseYq('2026-Q5'), null);
  assert.equal(lib.parseYq('2026-Q0'), null);
  assert.equal(lib.parseYq('2026Q3'), null);
  assert.equal(lib.parseYq(''), null);
});

test('quarterYms: 분기를 3개 연-월로 전개', () => {
  assert.deepEqual(lib.quarterYms(2026, 1), ['2026-01', '2026-02', '2026-03']);
  assert.deepEqual(lib.quarterYms(2026, 3), ['2026-07', '2026-08', '2026-09']);
  assert.deepEqual(lib.quarterYms(2026, 4), ['2026-10', '2026-11', '2026-12']);
});

test('coverageSummary: 범위/개월 수/누락 달 계산 (중복 무시)', () => {
  assert.deepEqual(lib.coverageSummary(['2026-05', '2026-07', '2026-06', '2026-05']),
    { min: '2026-05', max: '2026-07', count: 3, missing: [] });
  assert.deepEqual(lib.coverageSummary(['2025-11', '2026-02']),
    { min: '2025-11', max: '2026-02', count: 2, missing: ['2025-12', '2026-01'] });
  assert.equal(lib.coverageSummary([]), null);
});

test('aggregateRows: 캘린더 이름에 | 포함해도 표시 유지', () => {
  const agg = lib.aggregateRows([{ ym: '2026-07', week: '31', calendar: '운동|건강', hours: 1, allDay: false }]);
  assert.deepEqual(agg.weekly, [['2026-07', 'W31', '운동|건강', 1, 1]]);
  assert.deepEqual(agg.monthly, [['2026-07', '운동|건강', 1, 1]]);
});

test('buildExportText: 기간 라벨·카테고리/집계 섹션·상세 행 포함', () => {
  const text = lib.buildExportText('2026-07',
    [['2026-07', '건강', 3, 4.5]],
    [['2026-07', '운동캘린더', 3, 4.5]],
    [['2026-07', 'W31', '운동캘린더', 2, 2.5]],
    [['2026-07', 'W31', '2026-07-01', 'Wed', '운동캘린더', '헬스', '07:00', 1.5, '', '건강', 'Y']]);
  assert.ok(text.includes('2026-07 캘린더 기록'));
  assert.ok(text.includes('## 카테고리 집계'));
  assert.ok(text.includes('2026-07 | 건강 | 3 | 4.5'));
  assert.ok(text.includes('## 월별 집계'));
  assert.ok(text.includes('2026-07 | W31 | 운동캘린더 | 2 | 2.5'));
  assert.ok(text.includes('2026-07-01 | Wed | 건강 | 운동캘린더 | 헬스 | 1.5'));
});

test('escapeHtml_: & < > 이스케이프', () => {
  assert.equal(lib.escapeHtml_('<a & b>'), '&lt;a &amp; b&gt;');
});

test('classifyEvent: 캘린더 기본값 확정 > 규칙 순서(첫 매칭) > 미분류', () => {
  const rules = [
    { pattern: '여행|축제', category: '여행' },
    { pattern: '가족', category: '가족' },
  ];
  assert.equal(lib.classifyEvent('아무 제목', '일', rules), '일');
  assert.equal(lib.classifyEvent('가족 여행', '', rules), '여행');
  assert.equal(lib.classifyEvent('그냥 일정', '', rules), '미분류');
  assert.equal(lib.classifyEvent('Movie Night', '', [{ pattern: 'movie', category: '취미' }]), '취미');
  assert.equal(lib.classifyEvent('빈 패턴 무시', '', [{ pattern: ' | ', category: '취미' }]), '미분류');
});

test('isImportant: [중요] 태그 인식 (위치 무관)', () => {
  assert.equal(lib.isImportant('[중요] 종합소득세 검토 - 형구/희경'), true);
  assert.equal(lib.isImportant('세금 정리 [중요]'), true);
  assert.equal(lib.isImportant('중요한 일정'), false);
});

test('aggregateRows: 카테고리 집계 포함 (카테고리 없으면 미분류)', () => {
  const rows = [
    { ym: '2026-07', week: '31', calendar: 'personal', category: '취미', hours: 2, allDay: false },
    { ym: '2026-07', week: '31', calendar: 'personal', category: '취미', hours: 1, allDay: false },
    { ym: '2026-07', week: '31', calendar: '회사', category: '일', hours: 3, allDay: false },
    { ym: '2026-07', week: '32', calendar: 'personal', hours: 1, allDay: false },
  ];
  const agg = lib.aggregateRows(rows);
  assert.deepEqual(agg.categories, [
    ['2026-07', '미분류', 1, 1],
    ['2026-07', '일', 1, 3],
    ['2026-07', '취미', 2, 3],
  ]);
});

test('buildExportText: 프리앰블 교체 가능 (회고 등)', () => {
  const text = lib.buildExportText('2026-07', [], [], [], [], '회고 초안을 작성해줘.');
  assert.ok(text.startsWith('회고 초안을 작성해줘.'));
});

test('detailSheetName_/isDetailSheetName_: 연도별 이벤트 탭 이름 규칙', () => {
  assert.equal(lib.detailSheetName_(2026), '2026년 이벤트');
  assert.equal(lib.isDetailSheetName_('2026년 이벤트'), true);
  assert.equal(lib.isDetailSheetName_('월별 상세 2026'), false);
  assert.equal(lib.isDetailSheetName_('이벤트'), false);
  assert.equal(lib.isDetailSheetName_('2026년 이벤트 사본'), false);
});
