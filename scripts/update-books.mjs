// 알라딘 Open API(TTB)에서 아프로스미디어 도서를 받아 books.json을 갱신합니다.
// 사용: ALADIN_TTB_KEY=발급받은키 node scripts/update-books.mjs
// - 이미 있는 책: 판매 상태(절판/품절)와 알라딘 상품 번호만 갱신합니다. 직접 다듬은 책소개는 건드리지 않습니다.
// - 새 책: 알라딘의 제목·저자·출간일·표지·소개 글로 자동 추가합니다.
// - 영문이 비어 있는 책은 ANTHROPIC_API_KEY가 있으면 자동 번역해 title_en, lead_en, desc_en 등에 채웁니다.
// - 알라딘 응답이 비었거나 오류면 아무것도 바꾸지 않고 끝냅니다.
import { readFile, writeFile } from 'node:fs/promises';

const PUBLISHER = '아프로스미디어';
const FILE = new URL('../books.json', import.meta.url);
const KEY = process.env.ALADIN_TTB_KEY;

export const statusOf = s => /절판/.test(s || '') ? '절판' : /품절/.test(s || '') ? '품절' : '';
const decode = s => (s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&').replace(/<[^>]+>/g, '').trim();
export function authorOf(a) {
  // "고바야시 야스미 (지은이), 주자덕 (옮긴이)" → "고바야시 야스미 지음 · 주자덕 옮김"
  const role = { '지은이': '지음', '옮긴이': '옮김', '엮은이': '엮음', '그림': '그림', '글': '글' };
  const groups = []; let names = [];
  for (const part of (a || '').split(',').map(x => x.trim()).filter(Boolean)) {
    const m = part.match(/^(.*?)\s*\((.+?)\)$/);
    if (m) { names.push(m[1]); groups.push(names.join(' · ') + ' ' + (role[m[2]] || m[2])); names = []; }
    else names.push(part);
  }
  if (names.length) groups.push(names.join(' · '));
  return groups.join(' · ');
}
export function merge(current, items) {
  const byIsbn = new Map(current.map(b => [b.isbn, b]));
  let added = 0, changed = 0;
  for (const it of items) {
    if (it.publisher !== PUBLISHER || !it.isbn13) continue;
    if (it.mallType && it.mallType !== 'BOOK') continue;
    const status = statusOf(it.stockStatus);
    const old = byIsbn.get(it.isbn13);
    if (old) {
      if (old.status !== status || old.aladin !== String(it.itemId)) changed++;
      old.status = status; old.aladin = String(it.itemId);
      if (!old.yes && it.cover) old.cover = it.cover;
      continue;
    }
    const [title, ...rest] = decode(it.title).split(' - ');
    const book = { title, ed: '', sub: rest.join(' - '), author: authorOf(it.author), date: it.pubDate, isbn: it.isbn13,
      yes: '', kyobo: '', aladin: String(it.itemId), cover: it.cover || '', status, lead: '', desc: decode(it.description) };
    current.push(book); byIsbn.set(book.isbn, book); added++;
  }
  current.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  return { added, changed };
}
async function fetchAll() {
  const items = [];
  for (let page = 1; page <= 10; page++) {
    const url = 'https://www.aladin.co.kr/ttb/api/ItemSearch.aspx?' + new URLSearchParams({
      ttbkey: KEY, Query: PUBLISHER, QueryType: 'Publisher', SearchTarget: 'Book', MaxResults: '50', start: String(page),
      Sort: 'PublishTime', Cover: 'Big', output: 'js', Version: '20131101' });
    const res = await fetch(url);
    if (!res.ok) throw new Error('알라딘 응답 오류: HTTP ' + res.status);
    const data = await res.json();
    if (data.errorCode) throw new Error(`알라딘 API 오류 ${data.errorCode}: ${data.errorMessage}`);
    items.push(...(data.item || []));
    if (!data.item || data.item.length < 50 || items.length >= (data.totalResults || 0)) break;
  }
  return items;
}
// 영문이 비어 있는 책을 Claude API로 번역합니다. ANTHROPIC_API_KEY가 없으면 건너뜁니다(한글만 표시).
const EN_FIELDS = ['title', 'sub', 'author', 'lead', 'desc'];
export const needsEnglish = b => EN_FIELDS.some(f => b[f] && !b[f + '_en']);
export async function translateBook(b, apiKey, call = callClaude) {
  const src = Object.fromEntries(EN_FIELDS.filter(f => b[f] && !b[f + '_en']).map(f => [f, b[f]]));
  const prompt = `You translate Korean publisher catalogue copy into natural, concise English for a genre fiction publisher's website.
Return ONLY a JSON object with the same keys as the input. Rules:
- title: a natural English title. sub: subtitle. lead: one-line hook. desc: blurb, same length as the source, no added facts.
- author: romanize names in given-name-then-family-name order (e.g. 김영민 → Young-min Kim); "지음" is omitted, "옮김" becomes "Translated by ...", "글·그림" becomes "Story and art by ...". Join people with " · ".
Input:
${JSON.stringify(src)}`;
  const text = await call(prompt, apiKey);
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
  if (!KEY) { console.error('ALADIN_TTB_KEY 환경 변수가 없습니다.'); process.exit(1); }
  const current = JSON.parse(await readFile(FILE, 'utf8'));
  const items = await fetchAll();
  if (!items.some(i => i.publisher === PUBLISHER)) { console.error('알라딘에서 도서를 받지 못해 갱신하지 않았습니다.'); process.exit(1); }
  const r = merge(current, items);
  const AKEY = process.env.ANTHROPIC_API_KEY; let translated = 0;
  const todo = current.filter(needsEnglish);
  if (todo.length && !AKEY) console.log(`영문이 비어 있는 책 ${todo.length}종: ANTHROPIC_API_KEY가 없어 번역을 건너뜁니다.`);
  if (AKEY) for (const book of todo) {
    try { if (await translateBook(book, AKEY)) translated++; }
    catch (e) { console.error(`번역 실패(${book.title}): ${e.message}`); }   // 번역이 실패해도 목록 갱신은 계속합니다
  }
  await writeFile(FILE, JSON.stringify(current, null, 1) + '\n');
  console.log(`완료: 새 책 ${r.added}종 추가, ${r.changed}종 상태 갱신, 영문 번역 ${translated}종, 전체 ${current.length}종`);
}
