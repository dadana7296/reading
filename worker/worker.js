// 독서앱 중계 서버 (Cloudflare Worker)
// 웹페이지 ↔ 국립중앙도서관 / 노션 사이를 이어주고, API 키를 숨겨서 보관합니다.
//
// 클라우드플레어 "변수 및 비밀(Variables and Secrets)"에 넣을 값:
//   NLK_KEY      : 국립중앙도서관 인증키
//   NOTION_TOKEN : 노션 연결 키 (ntn_ 로 시작)
//   APP_TOKEN    : 앱 비밀번호 (아무 문자열. 앱 설정에도 똑같이 입력)

const NOTION_DB_ID = "9a4f08a3acdf82c1be130148aec087e5"; // 노션 '도서 DB'
const STATS_PAGE_ID = "7d2f08a3acdf83f8961e815bf9813cfa"; // 노션 '이번 달 독서 브리핑' (통계 연결용)
const NOTION_VERSION = "2022-06-28";
const SERVER_VERSION = 17; // 서버 코드를 바꿀 때마다 1씩 올려요
const STATUSES = ["읽고 싶은", "읽는 중", "완독", "중단"];
const GENRES = ["픽션", "논픽션", "시"];

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type,X-App-Token,X-File-Name",
};

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    try {
      if (!env.APP_TOKEN || req.headers.get("X-App-Token") !== env.APP_TOKEN) {
        return json({ error: "앱 비밀번호가 맞지 않아요" }, 401);
      }
      const url = new URL(req.url);
      const parts = url.pathname.split("/").filter(Boolean);

      if (req.method === "GET" && parts[0] === "ping") return json({ ok: true, version: SERVER_VERSION });
      if (req.method === "GET" && parts[0] === "search") return json(await search(url, env));
      if (parts[0] === "blocks" && req.method === "PATCH" && parts.length === 2) return json(await editBlock(parts[1], await req.json(), env));
      if (parts[0] === "blocks" && req.method === "DELETE" && parts.length === 2) { await notion(env, "blocks/" + parts[1], "DELETE"); return json({ ok: true }); }
      if (parts[0] === "books") {
        if (req.method === "GET" && parts.length === 1) return json(await listBooks(env));
        if (req.method === "GET" && parts.length === 2 && parts[1] === "options") return json(await listOptions(env));
        if (req.method === "POST" && parts.length === 1) return json(await createBook(await req.json(), env));
        if (req.method === "PATCH" && parts.length === 2) return json(await updateBook(parts[1], await req.json(), env));
        // 지우기: 노션 휴지통으로 옮겨요 (노션에서 되살릴 수 있어요)
        if (req.method === "DELETE" && parts.length === 2) { await notion(env, "pages/" + parts[1], "PATCH", { archived: true }); return json({ ok: true }); }
        if (req.method === "POST" && parts.length === 2 && parts[1] === "order") return json(await saveOrder(await req.json(), env));
        if (req.method === "POST" && parts.length === 3 && (parts[2] === "note" || parts[2] === "quote")) return json(await addNote(parts[1], await req.json(), env));
        if (req.method === "GET" && parts.length === 3 && parts[2] === "notes") return json(await listNotes(parts[1], env));
        if (req.method === "POST" && parts.length === 3 && parts[2] === "image") {
          return json(await uploadImage(parts[1], url.searchParams.get("kind"), req, env, parseInt(url.searchParams.get("vol") || "1", 10) || 1));
        }
      }
      return json({ error: "없는 주소예요" }, 404);
    } catch (e) {
      return json({ error: String(e.message || e) }, 500);
    }
  },
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}

// ───────── 국립중앙도서관 검색 ─────────
async function search(url, env) {
  const isbn = (url.searchParams.get("isbn") || "").replace(/[^0-9Xx]/g, "");
  const title = (url.searchParams.get("title") || "").trim();
  const author = (url.searchParams.get("author") || "").trim();
  const publisher = (url.searchParams.get("publisher") || "").trim();
  if (!isbn && !title && !author && !publisher) throw new Error("검색어가 없어요");
  const q = new URLSearchParams({
    cert_key: env.NLK_KEY,
    result_style: "json",
    page_no: "1",
    page_size: isbn ? "5" : "50",
    sort: "PUBLISH_PREDATE",
    order_by: "DESC",
  });
  if (isbn) q.set("isbn", isbn);
  else {
    if (title) q.set("title", title);
    if (author) q.set("author", author);
    if (publisher) q.set("publisher", publisher);
  }
  const res = await fetch("https://www.nl.go.kr/seoji/SearchApi.do?" + q);
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("국립중앙도서관 응답을 읽지 못했어요");
  }
  const seen = new Set();
  const results = [];
  for (const d of data.docs || []) {
    // 낱권 ISBN이 없으면 세트 ISBN이라도 (오래된 책은 EA_ISBN이 비어 있는 경우가 있어요)
    const isbn13 = String(d.EA_ISBN || d.SET_ISBN || "").replace(/[^0-9Xx]/g, "");
    if (!d.TITLE || (isbn13 && seen.has(isbn13))) continue;
    seen.add(isbn13);
    const { author, translator } = splitAuthor(d.AUTHOR || "");
    results.push({
      title: d.TITLE.trim(),
      author,
      translator,
      publisher: (d.PUBLISHER || "").trim(),
      isbn: isbn13,
      pages: parseInt(d.PAGE, 10) || null,
      size: (d.BOOK_SIZE || "").trim(),
      date: d.REAL_PUBLISH_DATE || d.PUBLISH_PREDATE || "",
      ebook: d.EBOOK_YN === "Y",
      edition: d.EDITION_STMT || "",
      genre: genreOf(d),
      kdc: String(d.KDC || "").trim(),
    });
  }
  return { results, version: SERVER_VERSION };
}

// 장르 대분류 (픽션·논픽션·시) 자동 판단
// KDC 문학(8xx)은 셋째 자리가 형식: 1 시, 2 희곡, 3 소설, 4 수필 … → 소설·희곡은 픽션, 시는 시, 나머지는 논픽션
// 문학이 아닌 분류(0~7, 9)는 논픽션. KDC가 없으면 ISBN 부가기호로: 문학(8xx)은 소설인지 알 수 없어서 비워 둬요
function genreOf(d) {
  const kdc = String(d.KDC || "").trim();
  const m = kdc.match(/^8(\d)(\d)/);
  if (m) return m[2] === "3" || m[2] === "2" ? "픽션" : m[2] === "1" ? "시" : m[2] === "0" ? "" : "논픽션";
  if (/^\d/.test(kdc)) return "논픽션";
  const add = String(d.EA_ADD_CODE || d.SET_ADD_CODE || "").replace(/\D/g, "");
  if (add.length === 5) return add[2] === "8" ? "" : "논픽션";
  return "";
}

function splitAuthor(raw) {
  const author = [];
  const translator = [];
  for (let p of raw.split(/[;,]/).map((s) => s.trim()).filter(Boolean)) {
    if (/^(옮긴이|역자)\s*[:：]/.test(p)) { translator.push(p.replace(/^[^:：]+[:：]\s*/, "")); continue; }
    p = p.replace(/^(지은이|저자|글|그림|엮은이)\s*[:：]\s*/, "");
    if (/(옮김|역|번역)$/.test(p)) translator.push(p.replace(/\s*(옮김|역|번역)$/, ""));
    else author.push(p.replace(/\s*(지음|저|글|著)$/, ""));
  }
  return { author: author.join(", "), translator: translator.join(", ") };
}

// ───────── 노션 ─────────
async function notion(env, path, method = "GET", body) {
  const res = await fetch("https://api.notion.com/v1/" + path, {
    method,
    headers: {
      Authorization: "Bearer " + env.NOTION_TOKEN,
      "Notion-Version": NOTION_VERSION,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error("노션 오류: " + (data.message || res.status));
  return data;
}

const txt = (p) => (p && (p.rich_text || p.title) || []).map((t) => t.plain_text).join("");
const fileList = (p) =>
  ((p && p.files) || []).map((f) => ({ name: f.name || "", url: f.type === "external" ? f.external.url : f.file.url }));

function toBook(page) {
  const p = page.properties;
  const covers = fileList(p["표지"]);
  const spines = fileList(p["책등"]);
  // 예전 책은 표지 칸에 책등(bookspine) 이미지가 같이 들어 있어서 이름으로 구분
  const isSpine = (f) => /spine|책등/i.test(f.name);
  // 여러 권짜리: 2권부터는 파일 이름 끝에 -v2, -v3 … (1권은 이름에 번호 없음)
  const volNo = (f) => +((f.name.match(/-v(\d+)\./) || [])[1] || 1);
  const cover = covers.find((f) => !isSpine(f) && volNo(f) === 1);
  const spine = spines.find((f) => volNo(f) === 1) || covers.find((f) => isSpine(f) && volNo(f) === 1);
  const byVol = (list) => Object.fromEntries(list.filter((f) => volNo(f) > 1).map((f) => [volNo(f), f.url]));
  let vols = null;
  try { const t = txt(p["낱권"]); if (t) vols = JSON.parse(t); } catch {}
  return {
    id: page.id,
    title: txt(p["이름"]),
    author: txt(p["저자"]),
    translator: txt(p["옮긴이"]),
    publisher: p["출판사"]?.select?.name || "",
    category: p["카테고리"]?.select?.name || "",
    genre: p["장르"]?.select?.name || "",
    subgenre: p["세부 장르"]?.select?.name || "",
    form: p["형태"]?.select?.name || "",
    own: p["소장 방식"]?.select?.name || "",
    platform: p["플랫폼"]?.select?.name || "",
    status: p["상태"]?.status?.name || "",
    start: p["시작일"]?.date?.start || "",
    end: p["종료일"]?.date?.start || "",
    rating: ((n) => (n.match(/★/g) || []).length + (n.includes("½") ? 0.5 : 0))(p["평점"]?.select?.name || ""),
    pages: p["전체페이지"]?.number || null,
    volumes: p["권수"]?.number || null,
    thick: p["두께"]?.number || null,
    isbn: txt(p["ISBN"]),
    size: txt(p["판형"]),
    cover: cover ? cover.url : "",
    spine: spine ? spine.url : "",
    vols: Array.isArray(vols) && vols.length > 1 ? vols : null,
    volCovers: byVol(covers.filter((f) => !isSpine(f))),
    volSpines: byVol(spines),
    order: p["책장 순서"]?.number ?? null,
    display: p["진열"]?.select?.name || "",
    created: page.created_time,
  };
}

async function listBooks(env) {
  const books = [];
  let cursor;
  do {
    const data = await notion(env, `databases/${NOTION_DB_ID}/query`, "POST", {
      page_size: 100,
      ...(cursor ? { start_cursor: cursor } : {}),
    });
    books.push(...data.results.map(toBook));
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  return { books };
}

const textChunksRT = (t) => { const c = []; for (let i = 0; i < t.length; i += 1900) c.push({ text: { content: t.slice(i, i + 1900) } }); return c.slice(0, 100); };
const rt = (s) => ({ rich_text: s ? [{ text: { content: String(s).slice(0, 1900) } }] : [] });
const today = () => new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); // 한국 날짜

async function createBook(b, env) {
  if (!b.title) throw new Error("제목이 없어요");
  const status = STATUSES.includes(b.status) ? b.status : "읽고 싶은";
  const props = {
    이름: { title: [{ text: { content: b.title.slice(0, 1900) } }] },
    저자: rt(b.author),
    옮긴이: rt(b.translator),
    ISBN: rt(b.isbn),
    판형: rt(b.size),
    상태: { status: { name: status } },
    "통계 DB": { relation: [{ id: STATS_PAGE_ID }] },
  };
  if (b.publisher) props["출판사"] = { select: { name: b.publisher.replace(/,/g, " ").slice(0, 100) } };
  if (b.pages) props["전체페이지"] = { number: Number(b.pages) };
  if (b.volumes) props["권수"] = { number: Math.max(1, Math.round(Number(b.volumes))) };
  for (const [k, name] of [["form", "형태"], ["own", "소장 방식"], ["platform", "플랫폼"]]) if (b[k]) props[name] = { select: { name: String(b[k]).replace(/,/g, " ").slice(0, 100) } };
  if (GENRES.includes(b.genre)) props["장르"] = { select: { name: b.genre } };
  if (b.subgenre) props["세부 장르"] = { select: { name: String(b.subgenre).replace(/,/g, " ").slice(0, 100) } };
  if (status === "읽는 중") props["시작일"] = { date: { start: today() } };
  if (status === "완독" || status === "중단") props["종료일"] = { date: { start: today() } };
  const page = await notion(env, "pages", "POST", { parent: { database_id: NOTION_DB_ID }, icon: { type: "external", external: { url: "https://www.notion.so/icons/book-closed_lightgray.svg" } }, properties: props, children: noteSkeleton() });
  return { book: toBook(page) };
}

// 삭제는 일부러 만들지 않았어요 (지우는 건 노션에서 직접)
async function updateBook(id, b, env) {
  const props = {};
  if (b.status) {
    if (!STATUSES.includes(b.status)) throw new Error("모르는 상태예요");
    const cur = toBook(await notion(env, "pages/" + id));
    props["상태"] = { status: { name: b.status } };
    if (b.status === "읽는 중" && !cur.start) props["시작일"] = { date: { start: today() } };
    if (b.status === "완독" || b.status === "중단") {
      props["종료일"] = { date: { start: today() } };
      if (!cur.start) props["시작일"] = { date: { start: today() } };
    }
  }
  // 책 정보 직접 수정 (빈 값이면 지워요)
  const sel = (v) => ({ select: v ? { name: String(v).replace(/,/g, " ").slice(0, 100) } : null });
  const date = (v) => ({ date: v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? { start: v } : null });
  if (b.title !== undefined) { if (!String(b.title).trim()) throw new Error("제목은 비울 수 없어요"); props["이름"] = { title: [{ text: { content: String(b.title).slice(0, 1900) } }] }; }
  if (b.author !== undefined) props["저자"] = rt(b.author);
  if (b.translator !== undefined) props["옮긴이"] = rt(b.translator);
  if (b.publisher !== undefined) props["출판사"] = sel(b.publisher);
  if (b.category !== undefined) props["카테고리"] = sel(b.category);
  if (b.genre !== undefined) {
    if (b.genre && !GENRES.includes(b.genre)) throw new Error("장르는 픽션·논픽션·시 중에서 골라 주세요");
    props["장르"] = sel(b.genre);
  }
  if (b.subgenre !== undefined) props["세부 장르"] = sel(b.subgenre);
  if (b.form !== undefined) props["형태"] = sel(b.form);
  if (b.own !== undefined) props["소장 방식"] = sel(b.own);
  if (b.platform !== undefined) props["플랫폼"] = sel(b.platform);
  if (b.start !== undefined) props["시작일"] = date(b.start);
  if (b.end !== undefined) props["종료일"] = date(b.end);
  if (b.pages === null || b.pages === "") props["전체페이지"] = { number: null };
  if (b.vols !== undefined) {
    // 낱권 정보: [{isbn, pages, size}, …] (1권부터 차례로). 2권 미만이면 지워요
    const list = Array.isArray(b.vols) ? b.vols.slice(0, 60).map((v) => ({ isbn: String(v.isbn || "").replace(/[^0-9Xx]/g, ""), pages: Number(v.pages) || null, size: String(v.size || "").slice(0, 20) })) : [];
    const t = list.length > 1 ? JSON.stringify(list) : "";
    props["낱권"] = { rich_text: t ? textChunksRT(t) : [] };
  }
  if (b.thick !== undefined) props["두께"] = { number: b.thick ? Math.max(0, Number(b.thick)) : null };
  if (b.volumes !== undefined) props["권수"] = { number: b.volumes ? Math.max(1, Math.round(Number(b.volumes))) : null };
  if (b.rating !== undefined) {
    // 반 개 단위 (예: 3.5 → ★★★½)
    const n = Math.round(Math.max(0, Math.min(5, Number(b.rating) || 0)) * 2) / 2;
    props["평점"] = { select: n ? { name: "★".repeat(Math.floor(n)) + (n % 1 ? "½" : "") } : null };
  }
  if (b.isbn !== undefined) props["ISBN"] = rt(b.isbn);
  if (b.size !== undefined) props["판형"] = rt(b.size);
  if (b.pages) props["전체페이지"] = { number: Number(b.pages) };
  if (b.display !== undefined) {
    if (b.display && !["전면", "책등", "눕힘"].includes(b.display)) throw new Error("모르는 진열 방식이에요");
    props["진열"] = { select: b.display ? { name: b.display } : null };
  }
  if (b.order !== undefined) props["책장 순서"] = { number: b.order === null ? null : Number(b.order) };
  if (!Object.keys(props).length) throw new Error("바꿀 내용이 없어요");
  const page = await notion(env, "pages/" + id, "PATCH", { properties: props });
  return { book: toBook(page) };
}

// 책장 순서 한꺼번에 저장 (한 번에 최대 40권)
async function saveOrder(b, env) {
  const items = Array.isArray(b.items) ? b.items.slice(0, 40) : [];
  for (const it of items) {
    await notion(env, "pages/" + it.id, "PATCH", { properties: { "책장 순서": { number: Number(it.order) } } });
  }
  return { ok: true, saved: items.length };
}

async function sendFile(env, blob, filename, contentType) {
  const up = await notion(env, "file_uploads", "POST", { filename, content_type: contentType });
  const form = new FormData();
  form.append("file", new File([blob], filename, { type: contentType }));
  const res = await fetch(`https://api.notion.com/v1/file_uploads/${up.id}/send`, {
    method: "POST",
    headers: { Authorization: "Bearer " + env.NOTION_TOKEN, "Notion-Version": NOTION_VERSION },
    body: form,
  });
  if (!res.ok) throw new Error("이미지 올리기 실패: " + (await res.text()).slice(0, 200));
  return { type: "file_upload", file_upload: { id: up.id }, name: filename };
}

// 이미 있는 노션 파일은 그대로 다시 넘기면 유지돼요
const keepFile = (f) => ({ name: f.name, type: "file", file: { url: f.url } });
const fileVol = (f) => +((f.name.match(/-v(\d+)\./) || [])[1] || 1);
async function uploadImage(id, kind, req, env, vol = 1) {
  if (kind !== "cover" && kind !== "spine") throw new Error("표지인지 책등인지 알 수 없어요");
  const contentType = req.headers.get("Content-Type") || "image/jpeg";
  if (!contentType.startsWith("image/")) throw new Error("이미지 파일만 올릴 수 있어요");
  const blob = await req.blob();
  if (blob.size > 5 * 1024 * 1024) throw new Error("이미지가 너무 커요 (5MB 이하)");
  const ext = contentType.includes("png") ? "png" : contentType.includes("webp") ? "webp" : "jpg";

  if (vol > 1) {
    // 2권부터: 같은 칸에 이름 끝 -vN 으로 더해요 (같은 권의 예전 이미지만 바꿔요)
    const cur = await notion(env, "pages/" + id);
    const prop = kind === "spine" ? "책등" : "표지";
    const others = fileList(cur.properties[prop]).filter((f) => fileVol(f) !== vol || (kind === "cover" && /spine|책등/i.test(f.name))).map(keepFile);
    const file = await sendFile(env, blob, `${kind === "spine" ? "bookspine" : "cover"}-v${vol}.${ext}`, contentType);
    const page = await notion(env, "pages/" + id, "PATCH", { properties: { [prop]: { files: [...others, file] } } });
    return { book: toBook(page) };
  }

  if (kind === "spine") {
    const cur = await notion(env, "pages/" + id);
    const keep = fileList(cur.properties["책등"]).filter((f) => fileVol(f) > 1).map(keepFile);
    const file = await sendFile(env, blob, `bookspine.${ext}`, contentType);
    const page = await notion(env, "pages/" + id, "PATCH", { properties: { 책등: { files: [file, ...keep] } } });
    return { book: toBook(page) };
  }

  // 표지를 바꿀 때: 예전처럼 표지 칸에 같이 있던 책등 이미지는 책등 칸으로 옮겨서 지켜요
  const page = await notion(env, "pages/" + id);
  const props = {};
  const oldSpine = fileList(page.properties["표지"]).find((f) => /spine|책등/i.test(f.name));
  if (oldSpine && !fileList(page.properties["책등"]).length) {
    const r = await fetch(oldSpine.url);
    if (!r.ok) throw new Error("기존 책등 이미지를 옮기지 못해서 표지를 바꾸지 않았어요. 다시 시도해 주세요");
    const t = r.headers.get("Content-Type") || "image/png";
    props["책등"] = { files: [await sendFile(env, await r.blob(), oldSpine.name || "bookspine.png", t)] };
  }
  const keepVols = fileList(page.properties["표지"]).filter((f) => fileVol(f) > 1).map(keepFile);
  props["표지"] = { files: [await sendFile(env, blob, `cover.${ext}`, contentType), ...keepVols] };
  const updated = await notion(env, "pages/" + id, "PATCH", { properties: props });
  return { book: toBook(updated) };
}


// ───────── 기록 칸: 책 페이지 본문의 요약 · 문장 · 관계도 · 할말 ─────────
// 칸 제목(짧은 줄)으로 찾아요. 예전 페이지의 "인상 깊은 문장", "나만의 서평 & 독후감"도 같은 칸으로 봐요
const NOTE_KINDS = {
  sum: { title: "📝 요약", keys: ["요약"] },
  quote: { title: "💬 문장", keys: ["인상 깊은 문장", "문장"] },
  rel: { title: "🕸️ 관계도", keys: ["관계도"] },
  talk: { title: "✍️ 할말", keys: ["할말", "서평", "독후감"] },
};
const blockText = (b) => { const v = b[b.type]; return v && v.rich_text ? v.rich_text.map((t) => t.plain_text).join("") : ""; };
const kindOfHeader = (b) => {
  const t = blockText(b).trim();
  if (!t || t.length > 24) return null;
  for (const [k, v] of Object.entries(NOTE_KINDS)) if (v.keys.some((key) => t.includes(key))) return k;
  return null;
};
async function pageBlocks(id, env) {
  const all = []; let cursor;
  do {
    const r = await notion(env, `blocks/${id}/children?page_size=100${cursor ? "&start_cursor=" + cursor : ""}`);
    all.push(...r.results); cursor = r.has_more ? r.next_cursor : null;
  } while (cursor && all.length < 1000);
  return all;
}
function sections(blocks) {
  const out = {};
  blocks.forEach((b, i) => {
    const k = kindOfHeader(b);
    if (!k || out[k]) return;
    let end = blocks.findIndex((x, j) => j > i && (x.type === "divider" || /^heading_/.test(x.type) || kindOfHeader(x)));
    out[k] = { h: i, end: end < 0 ? blocks.length : end };
  });
  return out;
}
const textChunks = (line) => { const c = []; for (let i = 0; i < line.length; i += 1900) c.push({ type: "text", text: { content: line.slice(i, i + 1900) } }); return c; };
const paraBlock = (line) => ({ object: "block", type: "paragraph", paragraph: { rich_text: textChunks(line) } });
const headerBlock = (k) => ({ object: "block", type: "paragraph", paragraph: { rich_text: [{ type: "text", text: { content: NOTE_KINDS[k].title }, annotations: { bold: true } }] } });
const divider = () => ({ object: "block", type: "divider", divider: {} });
// 새 책 페이지에 넣는 기본 칸
const noteSkeleton = () => Object.keys(NOTE_KINDS).flatMap((k) => [divider(), headerBlock(k), paraBlock("")]).concat([divider()]);

async function addNote(id, q, env) {
  const kind = NOTE_KINDS[q.kind] ? q.kind : "quote";
  const text = String(q.text || "").trim();
  if (!text) throw new Error("내용이 비어 있어요");
  const page = String(q.page || "").replace(/[^0-9]/g, "");
  const lines = (kind === "quote" && page ? page + "p " + text : text).split(/\n/).map((l) => l.trim()).filter(Boolean);
  const paras = lines.map(paraBlock);
  const blocks = await pageBlocks(id, env);
  const sec = sections(blocks)[kind];
  // 새로 생긴 줄의 id를 돌려줘서 앱이 노션을 다시 읽지 않아도 되게 해요
  const newIds = (r) => (r.results || []).filter((x) => x.type === "paragraph" && blockText(x).trim()).map((x) => x.id).slice(-paras.length);
  if (!sec) {
    const r = await notion(env, `blocks/${id}/children`, "PATCH", { children: [divider(), headerBlock(kind), ...paras] });
    return { ok: true, items: newIds(r).map((bid, i) => ({ id: bid, text: lines[i] })) };
  }
  let last = sec.h;
  for (let i = sec.h + 1; i < sec.end; i++) if (blockText(blocks[i]).trim() || blocks[i].type !== "paragraph") last = i;
  const empty = last === sec.h ? blocks.slice(sec.h + 1, sec.end).find((b) => b.type === "paragraph" && !blockText(b).trim()) : null;
  let ids = [];
  if (empty) {
    await notion(env, `blocks/${empty.id}`, "PATCH", { paragraph: { rich_text: paras[0].paragraph.rich_text } });
    ids.push(empty.id);
    if (paras.length > 1) ids.push(...newIds(await notion(env, `blocks/${id}/children`, "PATCH", { children: paras.slice(1), after: empty.id })).slice(-(paras.length - 1)));
  } else {
    ids = newIds(await notion(env, `blocks/${id}/children`, "PATCH", { children: paras, after: blocks[last].id }));
  }
  return { ok: true, items: ids.map((bid, i) => ({ id: bid, text: lines[i] })) };
}
async function listNotes(id, env) {
  const blocks = await pageBlocks(id, env);
  const secs = sections(blocks);
  const notes = {};
  for (const k of Object.keys(NOTE_KINDS)) {
    const sec = secs[k];
    notes[k] = sec ? blocks.slice(sec.h + 1, sec.end).map((b) => ({ id: b.id, text: blockText(b) })).filter((x) => x.text.trim()) : [];
  }
  return { notes };
}


// 선택 칸(카테고리·장르·출판사·형태·소장 방식·플랫폼)의 노션 선택지
async function listOptions(env) {
  const db = await notion(env, "databases/" + NOTION_DB_ID);
  const opt = (name) => (db.properties[name]?.select?.options || []).map((o) => o.name);
  return { options: { category: opt("카테고리"), genre: opt("장르"), subgenre: opt("세부 장르"), publisher: opt("출판사"), form: opt("형태"), own: opt("소장 방식"), platform: opt("플랫폼") } };
}


// 기록 한 줄 고치기 (문단·글머리표·인용 등 글자가 있는 블록)
async function editBlock(id, q, env) {
  const text = String(q.text || "").trim();
  if (!text) throw new Error("내용이 비어 있어요");
  const b = await notion(env, "blocks/" + id);
  if (!b[b.type] || !Array.isArray(b[b.type].rich_text)) throw new Error("이 칸은 앱에서 고칠 수 없어요");
  await notion(env, "blocks/" + id, "PATCH", { [b.type]: { rich_text: textChunks(text) } });
  return { ok: true };
}
