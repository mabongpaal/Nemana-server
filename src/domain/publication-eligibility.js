import { CategoryFamily, deriveCategoryFamily } from "./series-resolver.js";
import { parseTitle } from "./title-parser.js";

export const PublicationEligibility = Object.freeze({
  ELIGIBLE: "ELIGIBLE",
  NON_PHYSICAL: "NON_PHYSICAL",
  NON_BOOK_PRODUCT: "NON_BOOK_PRODUCT",
  BUNDLED_GOODS: "BUNDLED_GOODS",
});

const NON_PHYSICAL = /전자책|e-?book|dvd|blu-?ray|블루레이|음반/iu;
const NON_BOOK_CATEGORY = /문구|굿즈|토이|완구|퍼즐|컬러링|캘린더|다이어리|아크릴|피규어/iu;
const BOXED_SET = /(?:전권|완결|\d+\s*[~-]\s*\d+\s*권?).{0,18}(?:세트|박스|박스셋)|(?:세트|박스|박스셋).{0,18}(?:전권|완결|\d+\s*[~-]\s*\d+\s*권?)/iu;
const BUNDLED_GOODS = /(?:굿즈|아크릴\s*(?:스탠드|키링)|피규어|인형|캘린더|다이어리|포스터|엽서|카드|스티커).{0,15}(?:동봉|포함|증정|패키지|세트)|(?:동봉|포함|증정|패키지).{0,15}(?:굿즈|아크릴|피규어|인형|캘린더|다이어리|포스터|엽서|카드|스티커)/iu;
const STRICT_CANONICAL_GOODS_ADDITION = /(?:\+|플러스)\s*(?:굿즈|카드|포토\s*카드|엽서|스티커|아크릴\s*(?:스탠드|키링)|키링|피규어|인형|포스터|캘린더|다이어리)/iu;
const STANDALONE_MERCH = /\s[-–—:]\s*(?:직소\s*퍼즐|아크릴\s*(?:스탠드|키링)|피규어|포스터|캘린더|다이어리)\s*$/iu;
const NON_CATALOG_BOOK = /(?:공식\s*)?팬\s*북|(?:공식\s*)?가이드\s*북|설정집|화집|일러스트\s*집|아트\s*북/iu;
const PROMOTION_CORE = /초판|초회|특전|부록|증정|사은품|띠지/u;
const LIMITED_EDITION_SALES_CONTEXT = /한정(?:특전|카드|엽서|포토카드)/u;

/** Publication/Product eligibility only; edition classification is intentionally separate. */
export function classifyPublicationProduct(input = {}) {
  const title = String(input.title ?? "").normalize("NFKC");
  const category = String(input.category ?? "").normalize("NFKC");
  const evidence = `${title} ${category}`.trim();
  if (NON_PHYSICAL.test(evidence)) return rejected(PublicationEligibility.NON_PHYSICAL, "NON_PHYSICAL_PRODUCT");
  if (BOXED_SET.test(title) || BUNDLED_GOODS.test(title)) {
    return rejected(PublicationEligibility.BUNDLED_GOODS, "BUNDLED_GOODS_PRODUCT");
  }
  if (NON_BOOK_CATEGORY.test(category) || STANDALONE_MERCH.test(title)) {
    return rejected(PublicationEligibility.NON_BOOK_PRODUCT, "NON_BOOK_PRODUCT");
  }
  return { classification: PublicationEligibility.ELIGIBLE, eligible: true, reasons: ["PHYSICAL_BOOK_CANDIDATE"] };
}

/** Strict P0 canonical manga scope; independent from generic product eligibility. */
export function classifyCanonicalMangaPublication(input = {}) {
  const title = String(input.title ?? "").normalize("NFKC");
  const category = String(input.category ?? "").normalize("NFKC");
  const promotion = classifyCanonicalPromotion(title);
  if (!promotion.eligible) return promotion;
  if (STRICT_CANONICAL_GOODS_ADDITION.test(title)) return rejected("OUTSIDE_CANONICAL_SCOPE", "BUNDLED_GOODS_PRODUCT");
  if (!/^국내도서(?:>|\s|$)/u.test(category)) return rejected("OUTSIDE_CANONICAL_SCOPE", "NON_MANGA_CATEGORY");
  if (deriveCategoryFamily(category) !== CategoryFamily.MANGA) return rejected("OUTSIDE_CANONICAL_SCOPE", "NON_MANGA_CATEGORY");
  if (NON_CATALOG_BOOK.test(`${title} ${category}`)) return rejected("OUTSIDE_CANONICAL_SCOPE", "NON_CATALOG_BOOK_TYPE");
  return { classification: "CANONICAL_MANGA", eligible: true, reasons: ["CANONICAL_MANGA_SCOPE_CONFIRMED"] };
}

/** Canonical-only sales wording guard. Explicit Volume trailing context wins over global matching. */
export function classifyCanonicalPromotion(title) {
  const value = String(title ?? "").normalize("NFKC").replace(/\s+/gu, " ").trim();
  const parsed = parseTitle(value);
  const trailingText = String(parsed.trailingText ?? "").trim();
  if (trailingText && hasPromotionSalesWording(trailingText)) {
    return { classification: "NON_CANONICAL_PROMOTION", eligible: false, reasons: ["NON_CANONICAL_PROMOTION"], context: "VOLUME_TRAILING_TEXT" };
  }
  if (!parsed.volumeCandidate && hasPromotionSalesWording(value)) {
    return { classification: "NON_CANONICAL_PROMOTION", eligible: false, reasons: ["NON_CANONICAL_PROMOTION"], context: "TITLE_SUFFIX" };
  }
  return { classification: "NO_CANONICAL_PROMOTION", eligible: true, reasons: ["NO_CANONICAL_PROMOTION_WORDING"] };
}

function hasPromotionSalesWording(value) {
  const compact = String(value ?? "").normalize("NFKC").replace(/[\s._,:;+\-–—()[\]{}]+/gu, "").trim();
  if (!compact) return false;
  return PROMOTION_CORE.test(compact) || LIMITED_EDITION_SALES_CONTEXT.test(compact) || compact === "한정";
}

function rejected(classification, reason) { return { classification, eligible: false, reasons: [reason] }; }
