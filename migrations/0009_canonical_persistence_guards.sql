CREATE TABLE _canonical_volume_shape_preflight (
  valid INTEGER NOT NULL CHECK (valid = 1)
);

INSERT INTO _canonical_volume_shape_preflight (valid)
SELECT CASE WHEN EXISTS (
  SELECT 1 FROM canonical_volumes
  WHERE NOT (
    (volume_kind = 'NUMBERED' AND volume_number IS NOT NULL AND typeof(volume_number) = 'integer' AND volume_number >= 0 AND trim(volume_label) <> '')
    OR
    (volume_kind IN ('FRACTIONAL', 'LABELED', 'ALPHANUMERIC') AND volume_number IS NULL AND trim(volume_label) <> '')
  )
) THEN 0 ELSE 1 END;

DROP TABLE _canonical_volume_shape_preflight;

ALTER TABLE canonical_volumes ADD COLUMN logical_key TEXT;

UPDATE canonical_volumes
SET logical_key = CASE
  WHEN volume_kind = 'NUMBERED' AND volume_number IS NOT NULL THEN 'numbered:' || CAST(volume_number AS TEXT)
  WHEN volume_kind = 'FRACTIONAL' THEN 'fractional:' || printf('%g', CAST(volume_label AS REAL))
  WHEN volume_kind = 'LABELED' THEN 'labeled:' || CASE lower(trim(volume_label))
    WHEN '상권' THEN '상' WHEN '상' THEN '상'
    WHEN '중권' THEN '중' WHEN '중' THEN '중'
    WHEN '하권' THEN '하' WHEN '하' THEN '하'
    WHEN '전편' THEN '전' WHEN '전' THEN '전'
    WHEN '후편' THEN '후' WHEN '후' THEN '후'
    ELSE lower(trim(volume_label)) END
  WHEN volume_kind = 'ALPHANUMERIC' THEN 'alphanumeric:' || lower(trim(volume_label))
  ELSE NULL
END;

CREATE UNIQUE INDEX idx_canonical_volumes_series_logical_key
ON canonical_volumes(series_id, logical_key);

CREATE TRIGGER trg_canonical_volumes_shape_insert
BEFORE INSERT ON canonical_volumes
WHEN NOT (
  (NEW.volume_kind = 'NUMBERED' AND NEW.volume_number IS NOT NULL AND typeof(NEW.volume_number) = 'integer' AND NEW.volume_number >= 0 AND trim(NEW.volume_label) <> '')
  OR
  (NEW.volume_kind IN ('FRACTIONAL', 'LABELED', 'ALPHANUMERIC') AND NEW.volume_number IS NULL AND trim(NEW.volume_label) <> '')
)
BEGIN
  SELECT RAISE(ABORT, 'canonical volume shape invalid');
END;

CREATE TRIGGER trg_canonical_volumes_shape_update
BEFORE UPDATE OF volume_kind, volume_number, volume_label ON canonical_volumes
WHEN NOT (
  (NEW.volume_kind = 'NUMBERED' AND NEW.volume_number IS NOT NULL AND typeof(NEW.volume_number) = 'integer' AND NEW.volume_number >= 0 AND trim(NEW.volume_label) <> '')
  OR
  (NEW.volume_kind IN ('FRACTIONAL', 'LABELED', 'ALPHANUMERIC') AND NEW.volume_number IS NULL AND trim(NEW.volume_label) <> '')
)
BEGIN
  SELECT RAISE(ABORT, 'canonical volume shape invalid');
END;

CREATE TRIGGER trg_canonical_volumes_logical_key_insert
BEFORE INSERT ON canonical_volumes
WHEN NEW.logical_key IS NULL OR trim(NEW.logical_key) = ''
  OR NEW.logical_key IS NOT (
    CASE
      WHEN NEW.volume_kind = 'NUMBERED' AND NEW.volume_number IS NOT NULL THEN 'numbered:' || CAST(NEW.volume_number AS TEXT)
      WHEN NEW.volume_kind = 'FRACTIONAL' THEN 'fractional:' || printf('%g', CAST(NEW.volume_label AS REAL))
      WHEN NEW.volume_kind = 'LABELED' THEN 'labeled:' || CASE lower(trim(NEW.volume_label))
        WHEN '상권' THEN '상' WHEN '상' THEN '상'
        WHEN '중권' THEN '중' WHEN '중' THEN '중'
        WHEN '하권' THEN '하' WHEN '하' THEN '하'
        WHEN '전편' THEN '전' WHEN '전' THEN '전'
        WHEN '후편' THEN '후' WHEN '후' THEN '후'
        ELSE lower(trim(NEW.volume_label)) END
      WHEN NEW.volume_kind = 'ALPHANUMERIC' THEN 'alphanumeric:' || lower(trim(NEW.volume_label))
      ELSE NULL
    END
  )
BEGIN
  SELECT RAISE(ABORT, 'canonical volume logical_key mismatch');
END;

CREATE TRIGGER trg_canonical_volumes_series_immutable
BEFORE UPDATE OF series_id ON canonical_volumes
WHEN NEW.series_id IS NOT OLD.series_id
BEGIN
  SELECT RAISE(ABORT, 'canonical volume series_id is immutable');
END;

CREATE TRIGGER trg_canonical_volumes_logical_key_immutable
BEFORE UPDATE OF logical_key ON canonical_volumes
WHEN NEW.logical_key IS NOT OLD.logical_key
BEGIN
  SELECT RAISE(ABORT, 'canonical volume logical_key is immutable');
END;

CREATE TRIGGER trg_canonical_volumes_logical_identity_update
BEFORE UPDATE OF volume_kind, volume_number, volume_label, logical_key ON canonical_volumes
WHEN NEW.logical_key IS NULL OR trim(NEW.logical_key) = ''
  OR NEW.logical_key IS NOT (
    CASE
      WHEN NEW.volume_kind = 'NUMBERED' AND NEW.volume_number IS NOT NULL THEN 'numbered:' || CAST(NEW.volume_number AS TEXT)
      WHEN NEW.volume_kind = 'FRACTIONAL' THEN 'fractional:' || printf('%g', CAST(NEW.volume_label AS REAL))
      WHEN NEW.volume_kind = 'LABELED' THEN 'labeled:' || CASE lower(trim(NEW.volume_label))
        WHEN '상권' THEN '상' WHEN '상' THEN '상'
        WHEN '중권' THEN '중' WHEN '중' THEN '중'
        WHEN '하권' THEN '하' WHEN '하' THEN '하'
        WHEN '전편' THEN '전' WHEN '전' THEN '전'
        WHEN '후편' THEN '후' WHEN '후' THEN '후'
        ELSE lower(trim(NEW.volume_label)) END
      WHEN NEW.volume_kind = 'ALPHANUMERIC' THEN 'alphanumeric:' || lower(trim(NEW.volume_label))
      ELSE NULL
    END
  )
BEGIN
  SELECT RAISE(ABORT, 'canonical volume logical identity mismatch');
END;

ALTER TABLE canonical_series ADD COLUMN creation_guard_key TEXT;

CREATE UNIQUE INDEX idx_canonical_series_creation_guard
ON canonical_series(creation_guard_key)
WHERE creation_guard_key IS NOT NULL;
