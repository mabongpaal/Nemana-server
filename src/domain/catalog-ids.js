const PREFIXES = Object.freeze({
  SERIES: "ser",
  VOLUME: "vol",
  ITEM: "item",
  VERIFICATION: "verify",
});

export function createSeriesId() {
  return createCatalogId(PREFIXES.SERIES);
}

export function createVolumeId() {
  return createCatalogId(PREFIXES.VOLUME);
}

export function createItemId() {
  return createCatalogId(PREFIXES.ITEM);
}

export function createVerificationEventId() {
  return createCatalogId(PREFIXES.VERIFICATION);
}

function createCatalogId(prefix) {
  return `${prefix}_${globalThis.crypto.randomUUID()}`;
}
