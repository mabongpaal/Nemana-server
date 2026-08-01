import http from 'node:http';
import { loadCatalog, searchCatalog } from './catalog.mjs';

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || '0.0.0.0';
const catalog = await loadCatalog();

function json(response, status, body) {
  response.writeHead(status, {'content-type':'application/json; charset=utf-8','access-control-allow-origin':'*','cache-control':'no-store'});
  response.end(JSON.stringify(body));
}

export const server = http.createServer((request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  if (request.method !== 'GET') return json(response, 405, {error:'method_not_allowed'});
  if (url.pathname === '/health') return json(response, 200, {status:'ok', service:'nemana-catalog', schemaVersion:catalog.schemaVersion, generatedAt:catalog.generatedAt, seriesCount:catalog.series.length});
  if (url.pathname === '/v1/catalog') return json(response, 200, catalog);
  if (url.pathname === '/v1/search') return json(response, 200, {query:url.searchParams.get('q') || '', series:searchCatalog(catalog, url.searchParams.get('q') || '')});
  const match = url.pathname.match(/^\/v1\/series\/([^/]+)$/);
  if (match) {
    const series = catalog.series.find(item => item.id === decodeURIComponent(match[1]));
    return series ? json(response, 200, series) : json(response, 404, {error:'series_not_found'});
  }
  return json(response, 404, {error:'not_found'});
});

if (process.env.NODE_ENV !== 'test') server.listen(port, host, () => console.log(`Nemana catalog server: http://${host}:${port}`));
