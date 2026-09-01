/** @param {string|number|null|undefined} value */
export function normalizeIsbn(value) {
  return String(value ?? "").toUpperCase().replace(/[^0-9X]/gu, "");
}

/** @param {string|number|null|undefined} value */
export function isValidIsbn10(value) {
  const isbn = normalizeIsbn(value);
  if (!/^\d{9}[\dX]$/u.test(isbn)) return false;
  const sum = [...isbn].reduce((total, character, index) => {
    const digit = character === "X" ? 10 : Number(character);
    return total + digit * (10 - index);
  }, 0);
  return sum % 11 === 0;
}

/** @param {string|number|null|undefined} value */
export function isValidIsbn13(value) {
  const isbn = normalizeIsbn(value);
  if (!/^\d{13}$/u.test(isbn)) return false;
  if (!/^(?:978|979)/u.test(isbn)) return false;
  const sum = [...isbn].reduce((total, character, index) => total + Number(character) * (index % 2 === 0 ? 1 : 3), 0);
  return sum % 10 === 0;
}

/** @param {string|number|null|undefined} value */
export function isbn10ToIsbn13(value) {
  const isbn10 = normalizeIsbn(value);
  if (!isValidIsbn10(isbn10)) return null;
  const body = `978${isbn10.slice(0, 9)}`;
  const sum = [...body].reduce((total, character, index) => total + Number(character) * (index % 2 === 0 ? 1 : 3), 0);
  return `${body}${(10 - (sum % 10)) % 10}`;
}

/** Returns a checksum-verified canonical ISBN-13 when possible. */
export function canonicalizeIsbn(value) {
  const isbn = normalizeIsbn(value);
  if (isValidIsbn13(isbn)) return isbn;
  return isValidIsbn10(isbn) ? isbn10ToIsbn13(isbn) : null;
}
