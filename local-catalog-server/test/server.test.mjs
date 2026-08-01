import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCatalog, searchCatalog } from '../src/catalog.mjs';

test('catalog contains only source-backed physical volumes', async () => {
  const catalog = await loadCatalog();
  assert.ok(catalog.series.length > 0);
  for (const series of catalog.series) for (const edition of series.editions) for (const volume of edition.volumes) {
    assert.match(volume.isbn, /^\d{10}(\d{3})?$/);
    assert.ok(volume.sourceUrl.startsWith('https://'));
    assert.ok(volume.verifiedAt);
  }
});

test('search finds series by ISBN without inventing volumes', async () => {
  const catalog = await loadCatalog();
  const result = searchCatalog(catalog, '9791172886790');
  assert.equal(result.length, 1);
  assert.equal(result[0].title, '봇치·더·록!');
});
