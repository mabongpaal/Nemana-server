import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const catalogPath = process.env.NEMANA_CATALOG_PATH || path.join(root, 'data', 'catalog.json');

export async function loadCatalog() {
  const catalog = JSON.parse(await readFile(catalogPath, 'utf8'));
  validateCatalog(catalog);
  return catalog;
}

export function validateCatalog(catalog) {
  if (!Array.isArray(catalog.series)) throw new Error('catalog.series must be an array');
  const isbns = new Set();
  for (const series of catalog.series) {
    if (!series.id || !series.title || !Array.isArray(series.editions)) throw new Error('invalid series');
    for (const edition of series.editions) {
      if (!edition.id || !edition.language || !edition.name || !edition.publisher || !Array.isArray(edition.volumes)) throw new Error(`invalid edition: ${series.id}`);
      let previous = 0;
      for (const volume of edition.volumes) {
        if (!Number.isInteger(volume.number) || volume.number <= previous) throw new Error(`volumes must be ordered: ${edition.id}`);
        if (!/^\d{10}(\d{3})?$/.test(volume.isbn)) throw new Error(`invalid ISBN: ${volume.isbn}`);
        if (!volume.sourceUrl || !volume.verifiedAt) throw new Error(`unverified volume: ${volume.isbn}`);
        if (isbns.has(volume.isbn)) throw new Error(`duplicate ISBN: ${volume.isbn}`);
        isbns.add(volume.isbn); previous = volume.number;
      }
    }
  }
}

export function searchCatalog(catalog, rawQuery) {
  const query = rawQuery.trim().toLocaleLowerCase('ko-KR');
  if (!query) return [];
  return catalog.series.filter(series =>
    series.title.toLocaleLowerCase('ko-KR').includes(query) ||
    series.author.toLocaleLowerCase('ko-KR').includes(query) ||
    series.editions.some(edition => edition.volumes.some(volume => volume.isbn === query))
  );
}
