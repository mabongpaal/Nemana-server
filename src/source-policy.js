export function normalizeAuthorDisplay(value) {
  return String(value).normalize("NFKC")
    .replace(/\s*\((?:지은이|글|그림|원작|옮긴이|저자|스토리|일러스트)[^)]*\)/gi, "")
    .replace(/\s+/g, " ").trim();
}

export function hasExcludedPublisherQualifier(value) {
  const publisher = String(value).normalize("NFKC");
  return /(?:^|\s|\()(?:주식회사|유한회사|주|유)(?:\)|\s|$)|㈜/i.test(publisher);
}

export function normalizePublisherDisplay(value) {
  return String(value).normalize("NFKC")
    .replace(/^\s*도서출판\s*/i, "")
    .replace(/\s*\((?:만화|코믹스|출판|도서)\)\s*$/i, "")
    .replace(/\s+/g, " ").trim();
}

export function extractReleaseVolumes(html) {
  const text = htmlToText(html);
  const volumes = new Set();
  const anchor = /(대한민국|한국|국내|정발|발매\s*현황)/gi;
  for (const match of text.matchAll(anchor)) {
    const window = text.slice(Math.max(0, match.index - 120), Math.min(text.length, match.index + 1500));
    for (const numberMatch of window.matchAll(/(?:제\s*)?(\d{1,3})\s*권/g)) {
      const number = Number(numberMatch[1]);
      if (number >= 1 && number <= 200) volumes.add(number);
    }
  }
  return [...volumes].sort((a, b) => a - b);
}

export function extractWorkTitleCandidates(html) {
  const withoutScripts = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");
  const candidates = new Set();
  const sectionPattern = /(스핀오프|미디어\s*믹스|파생\s*작품|관련\s*작품|소설판|만화판)[\s\S]{0,12000}/gi;
  for (const section of withoutScripts.match(sectionPattern) || []) {
    for (const link of section.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/gi)) {
      const title = htmlToText(link[1]).replace(/\[[^\]]*]/g, "").trim();
      if (title.length >= 2 && title.length <= 100 && !/^(편집|목차|보기|출처|각주|공식|홈페이지)$/i.test(title)) candidates.add(title);
      if (candidates.size >= 120) break;
    }
    if (candidates.size >= 120) break;
  }
  return [...candidates];
}

function htmlToText(value) {
  return String(value)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">")
    .replace(/&#39;|&apos;/gi, "'").replace(/&quot;/gi, "\"")
    .replace(/\s+/g, " ").trim();
}
