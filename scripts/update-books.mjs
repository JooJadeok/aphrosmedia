// 예스24 Open API에서 아프로스미디어 도서를 받아 books.json을 갱신합니다.
// 사용: YES24_API_KEY=발급받은키 node scripts/update-books.mjs
// - 이미 있는 책: 판매 상태(절판/품절)만 갱신합니다. 직접 다듬은 책소개는 건드리지 않습니다.
// - 새 책: 예스24의 제목·저자·출간일·상품 번호·소개 글로 자동 추가합니다.
// - 영문이 비어 있는 책은 ANTHROPIC_API_KEY가 있으면 자동 번역해 title_en, lead_en, desc_en 등에 채웁니다.
// - 예스24 응답이 비었거나 오류면 아무것도 바꾸지 않고 끝냅니다.
import { readFile, writeFile } from 'node:fs/promises';

const PUBLISHER = '아프로스미디어';
const API = 'https://apis.yes24.com/v1/goods';
const FILE = new URL('../books.json', import.meta.url);
const KEY = process.env.YES24_API_KEY;
const sleep = ms => new Promise(r => setTimeout(r, ms));

export const statusOf = s => /절판/.test(s || '') ? '절판' : /품절/.test(s || '') ? '품절' : '';
export const dateOf = s => { const d = String(s || '').replace(/\D/g, ''); return d.length >= 8 ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}` : ''; };
const strip = s => String(s || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
export function blurbOf(s, max = 320) {            // 소개 글을 문장 단위로 잘라 max자 이내로
  const t = strip(s); if (t.length <= max) return t;
  const cut = t.slice(0, max), end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('다. '), cut.lastIndexOf('…'), cut.lastIndexOf('? '));
  return end > max * 0.4 ? cut.slice(0, end + 1).trim() : cut.trim() + '…';
}
export function authorOf(a) {
  // "고바야시 야스미 저/주자덕 역" → "고바야시 야스미 지음 · 주자덕 옮김", "강태진 글그림" → "강태진 글·그림"
  const role = { '저': '지음', '공저': '지음', '편저': '엮음', '편': '엮음', '역': '옮김', '글그림': '글·그림', '글': '글', '그림': '그림' };
  const parts = String(a || '').split('/').map(x => x.trim()).filter(Boolean).map(p => {
    const m = p.match(/^(.*?)\s+(공저|편저|글그림|저|편|역|글|그림)$/);
    const names = (m ? m[1] : p).split(',').map(x => x.trim()).filter(Boolean).join(' · ');
    return m ? `${names} ${role[m[2]]}` : names;
  });
  if (parts.length === 1 && !/(지음|엮음|옮김|글|그림)$/.test(parts[0])) parts[0] += ' 지음';
  return parts.join(' · ');
}
export function merge(current, items) {
  const byIsbn = new Map(current.map(b => [b.isbn, b]));
  let added = 0, changed = 0;
  for (const it of items) {
    if (String(it.publisher || '').trim() !== PUBLISHER || !it.isbn13) continue;
    const status = statusOf(it.itemStatus);
    const old = byIsbn.get(it.isbn13);
    if (old) {
      if (old.status !== status) changed++;
      old.status = status;
      if (!old.yes && it.itemId) old.yes = String(it.itemId);
      continue;
    }
    const date = dateOf(it.publishDate);
    if (!date) continue;
    const book = { title: strip(it.title), ed: '', sub: strip(it.subTitle), author: authorOf(it.author), date, isbn: it.isbn13,
      yes: String(it.itemId || ''), kyobo: '', aladin: '', cover: it.cover || '', status, lead: '', desc: blurbOf(it.contentDetail?.bookIntroduction) };
    current.push(book); byIsbn.set(book.isbn, book); added++;
  }
  current.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  return { added, changed };
}
async function call(path, params) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch(`${API}/${path}?` + new URLSearchParams(params), { headers: { 'X-Api-Key': KEY } });
    if (res.status === 429 && attempt === 0) { await sleep((Number(res.headers.get('Retry-After')) || 2) * 1000); continue; }
    if (res.status === 404) return null;                                   // 결과 없음
    if (!res.ok) throw new Error(`예스24 응답 오류: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    const data = await res.json();
    if (!data.success) throw new Error(`예스24 API 오류 ${data.errorCode}: ${data.message}`);
    return data.data;
  }
  throw new Error('예스24 호출 한도 초과');
}
async function fetchList() {
  const items = [];
  for (let page = 1; page <= 10; page++) {
    const d = await call('itemList', { query: PUBLISHER, category: 'BOOK', sort: 'RECENT', page: String(page), pageSize: '100', detail: 'Y' });
    const got = d?.items || [];
    items.push(...got);
    if (got.length < 100 || items.length >= (d.totalCount || 0)) break;
    await sleep(300);
  }
  return items;
}
async function fetchDetail(isbn) {                                           // 검색 목록에 안 잡힌 책의 판매 상태 확인용
  const d = await call('itemDetail', { searchType: 'ISBN13', query: isbn, detail: 'N' });
  return d?.data || d?.item || d?.items?.[0] || (d?.isbn13 ? d : null);
}

// 영문이 비어 있는 책을 Claude API로 번역합니다. ANTHROPIC_API_KEY가 없으면 건너뜁니다(한글만 표시).
const EN_FIELDS = ['title', 'sub', 'author', 'lead', 'desc'];
export const needsEnglish = b => EN_FIELDS.some(f => b[f] && !b[f + '_en']);
export async function translateBook(b, apiKey, callFn = callClaude) {
  const src = Object.fromEntries(EN_FIELDS.filter(f => b[f] && !b[f + '_en']).map(f => [f, b[f]]));
  const prompt = `You translate Korean publisher catalogue copy into natural, concise English for a genre fiction publisher's website.
Return ONLY a JSON object with the same keys as the input. Rules:
- title: a natural English title. sub: subtitle. lead: one-line hook. desc: blurb, same length as the source, no added facts.
- author: romanize names in given-name-then-family-name order (e.g. 김영민 → Young-min Kim); "지음" is omitted, "옮김" becomes "Translated by ...", "글·그림" becomes "Story and art by ...". Join people with " · ".
Input:
${JSON.stringify(src)}`;
  const text = await callFn(prompt, apiKey);
  const out = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  let n = 0;
  for (const f of Object.keys(src)) if (typeof out[f] === 'string' && out[f].trim()) { b[f + '_en'] = out[f].trim(); n++; }
  return n;
}
async function callClaude(prompt, apiKey) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: process.env.TRANSLATE_MODEL || 'claude-haiku-5-5', max_tokens: 1500, messages: [{ role: 'user', content: prompt }] }) });
  if (!res.ok) throw new Error('번역 API 오류: HTTP ' + res.status + ' ' + (await res.text()).slice(0, 200));
  return (await res.json()).content.map(c => c.text || '').join('');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!KEY) { console.error('YES24_API_KEY 환경 변수가 없습니다.'); process.exit(1); }
  const current = JSON.parse(await readFile(FILE, 'utf8'));
  const items = (await fetchList()).filter(i => String(i.publisher || '').trim() === PUBLISHER);
  console.log(`예스24 검색에서 ${PUBLISHER} 도서 ${items.length}종 확인`);
  const seen = new Set(items.map(i => i.isbn13));
  let looked = 0;
  for (const b of current.filter(b => !seen.has(b.isbn))) {                  // 목록에 없던 기존 책은 한 권씩 상태 확인
    await sleep(300);
    try { const it = await fetchDetail(b.isbn); if (it) { items.push({ ...it, publisher: PUBLISHER, isbn13: b.isbn }); looked++; } }
    catch (e) { console.error(`상태 확인 실패(${b.title}): ${e.message}`); }
  }
  if (!items.length) { console.error('예스24에서 도서를 받지 못해 갱신하지 않았습니다.'); process.exit(1); }
  const r = merge(current, items);
  const AKEY = process.env.ANTHROPIC_API_KEY; let translated = 0;
  const todo = current.filter(needsEnglish);
  if (todo.length && !AKEY) console.log(`영문이 비어 있는 책 ${todo.length}종: ANTHROPIC_API_KEY가 없어 번역을 건너뜁니다.`);
  if (AKEY) for (const book of todo) {
    try { if (await translateBook(book, AKEY)) translated++; }
    catch (e) { console.error(`번역 실패(${book.title}): ${e.message}`); }   // 번역이 실패해도 목록 갱신은 계속합니다
  }
  await writeFile(FILE, JSON.stringify(current, null, 1) + '\n');
  console.log(`완료: 새 책 ${r.added}종 추가, ${r.changed}종 상태 갱신(개별 확인 ${looked}종), 영문 번역 ${translated}종, 전체 ${current.length}종`);
}
