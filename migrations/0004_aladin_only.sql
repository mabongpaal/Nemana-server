DELETE FROM catalog_items
WHERE verification_status = 'national-library-only'
   OR (verified_sources = 'national-library' AND verification_status != 'corrected');

UPDATE catalog_items
SET verification_status = 'aladin-verified',
    verified_sources = 'aladin'
WHERE verified_sources LIKE '%aladin%';

DELETE FROM catalog_series
WHERE id NOT IN (SELECT DISTINCT series_id FROM catalog_items);
