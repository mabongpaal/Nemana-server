const MAX_MUTATIONS = 100;
const MAX_MUTATION_ID_LENGTH = 200;
const MAX_VOLUME_ID_LENGTH = 200;
const D1_MAX_BOUND_PARAMETERS = 100;

export async function getCanonicalOwnership(input, dependencies) {
  const userId = requiredUserId(input?.userId);
  const { db, repository } = requiredDependencies(dependencies);
  const [state, ownedRows] = await Promise.all([
    db.prepare(`SELECT revision, initialized_at, updated_at
      FROM user_ownership_state WHERE user_id = ?`).bind(userId).first(),
    db.prepare(`SELECT volume_id, owned_at, updated_at
      FROM user_owned_volumes WHERE user_id = ? ORDER BY volume_id`).bind(userId).all(),
  ]);
  const finalIds = new Set();
  const rows = ownedRows.results || [];
  const resolutions = await resolveVolumeIds(rows.map((row) => row.volume_id), repository);
  for (const row of rows) finalIds.add(resolutions.get(row.volume_id).id);
  return {
    revision: nonnegativeRevision(state?.revision),
    initialized: Boolean(state?.initialized_at || finalIds.size > 0),
    ownedVolumeIds: [...finalIds].sort(compareText),
  };
}

export async function applyCanonicalOwnershipMutations(input, dependencies) {
  const userId = requiredUserId(input?.userId);
  const { db, repository } = requiredDependencies(dependencies);
  const mutations = input?.body?.mutations;
  if (!Array.isArray(mutations)) throw ownershipError("INVALID_MUTATIONS", 400);
  if (mutations.length > MAX_MUTATIONS) throw ownershipError("TOO_MANY_MUTATIONS", 400);
  if (mutations.length === 0) return getCanonicalOwnership({ userId }, { db, repository });

  const mutationIds = mutations.map((mutation) => requiredMutationId(mutation?.mutationId));
  const [alreadyApplied, ownedRows] = await Promise.all([
    loadAppliedMutationIds(db, userId, mutationIds),
    db.prepare(`SELECT volume_id, owned_at, updated_at
      FROM user_owned_volumes WHERE user_id = ? ORDER BY volume_id`).bind(userId).all(),
  ]);
  const seenInRequest = new Set();
  const pendingMutations = [];

  for (let index = 0; index < mutations.length; index += 1) {
    const mutationId = mutationIds[index];
    if (alreadyApplied.has(mutationId) || seenInRequest.has(mutationId)) continue;
    seenInRequest.add(mutationId);
    const mutation = mutations[index];
    if (!mutation || typeof mutation !== "object" || Array.isArray(mutation)) {
      throw ownershipError("INVALID_MUTATION", 400);
    }
    if (typeof mutation.owned !== "boolean") throw ownershipError("INVALID_OWNED_VALUE", 400);
    const volumeId = requiredVolumeId(mutation.volumeId);
    pendingMutations.push({ mutationId, requestedVolumeId: volumeId, owned: mutation.owned });
  }

  if (pendingMutations.length === 0) return getCanonicalOwnership({ userId }, { db, repository });

  const storedRows = ownedRows.results || [];
  const resolutions = await resolveVolumeIds([
    ...pendingMutations.map((mutation) => mutation.requestedVolumeId),
    ...storedRows.map((row) => row.volume_id),
  ], repository);
  const newMutations = pendingMutations.map((mutation) => {
    const resolved = resolutions.get(mutation.requestedVolumeId);
    if (!resolved.volumeExists) throw ownershipError("CANONICAL_VOLUME_NOT_FOUND", 404);
    return { mutationId: mutation.mutationId, volumeId: resolved.id, owned: mutation.owned };
  });
  const aliasesByFinalId = new Map();
  for (const row of storedRows) {
    const resolved = resolutions.get(row.volume_id);
    const aliases = aliasesByFinalId.get(resolved.id) || new Set();
    aliases.add(row.volume_id);
    aliasesByFinalId.set(resolved.id, aliases);
  }

  const now = dependencies.now?.() || new Date().toISOString();
  const statements = [
    db.prepare(`INSERT INTO user_ownership_state
      (user_id, revision, initialized_at, updated_at) VALUES (?, 0, ?, ?)
      ON CONFLICT(user_id) DO NOTHING`).bind(userId, now, now),
  ];

  for (const mutation of newMutations) {
    const aliases = aliasesByFinalId.get(mutation.volumeId) || new Set();
    if (mutation.owned) {
      const obsoleteAliases = [...aliases].filter((id) => id !== mutation.volumeId);
      statements.push(...deleteOwnedVolumeStatements(db, userId, obsoleteAliases));
      statements.push(db.prepare(`INSERT INTO user_owned_volumes
        (user_id, volume_id, owned_at, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id, volume_id) DO UPDATE SET updated_at = excluded.updated_at`)
        .bind(userId, mutation.volumeId, now, now));
      aliasesByFinalId.set(mutation.volumeId, new Set([mutation.volumeId]));
    } else {
      statements.push(...deleteOwnedVolumeStatements(db, userId, [...new Set([...aliases, mutation.volumeId])]));
      aliasesByFinalId.delete(mutation.volumeId);
    }
    statements.push(db.prepare(`INSERT INTO user_ownership_mutations
      (user_id, mutation_id, volume_id, owned, applied_at) VALUES (?, ?, ?, ?, ?)`)
      .bind(userId, mutation.mutationId, mutation.volumeId, mutation.owned ? 1 : 0, now));
    statements.push(db.prepare(`UPDATE user_ownership_state
      SET revision = revision + 1, initialized_at = COALESCE(initialized_at, ?), updated_at = ?
      WHERE user_id = ?`).bind(now, now, userId));
  }

  try {
    await db.batch(statements);
  } catch (error) {
    if (isUniquenessConflict(error)) {
      return retryAfterConcurrentDuplicate({ userId, body: input.body }, dependencies);
    }
    throw error;
  }
  return getCanonicalOwnership({ userId }, { db, repository });
}

export function canonicalOwnershipError(error) {
  if (!error || error.name !== "CanonicalOwnershipError") return null;
  return { code: error.code, status: error.status };
}

async function retryAfterConcurrentDuplicate(input, dependencies) {
  if (dependencies.concurrentRetry === false) throw ownershipError("OWNERSHIP_MUTATION_CONFLICT", 409);
  return applyCanonicalOwnershipMutations(input, { ...dependencies, concurrentRetry: false });
}

async function resolveVolumeIds(volumeIds, repository) {
  const uniqueIds = [...new Set(volumeIds)];
  if (uniqueIds.length === 0) return new Map();
  try {
    const resolvedValues = await repository.resolveRedirects(uniqueIds, { entityType: "VOLUME", maxHops: 20 });
    const resolvedByInputId = new Map(resolvedValues.map((value, index) => [uniqueIds[index], value]));
    const finalIds = [...new Set(resolvedValues.map((value) => value.id))];
    const [terminalRedirects, finalVolumes] = await Promise.all([
      repository.getRedirectsByOldIds(finalIds),
      repository.getVolumesByIds(finalIds),
    ]);
    const terminalRedirectById = new Map(terminalRedirects.map((redirect) => [redirect.oldId, redirect]));
    const existingVolumeIds = new Set(finalVolumes.map((volume) => volume.id));
    const results = new Map();
    for (const inputId of uniqueIds) {
      const resolved = resolvedByInputId.get(inputId);
      const terminalRedirect = terminalRedirectById.get(resolved.id);
      if (terminalRedirect && terminalRedirect.entityType !== "VOLUME") {
        throw new Error("Catalog redirect entity type mismatch");
      }
      const volumeExists = existingVolumeIds.has(resolved.id);
      if (!volumeExists && resolved.redirected) throw ownershipError("CANONICAL_REDIRECT_INVALID", 500);
      results.set(inputId, { ...resolved, volumeExists });
    }
    return results;
  } catch (error) {
    if (error?.name === "CanonicalOwnershipError") throw error;
    throw ownershipError("CANONICAL_REDIRECT_INVALID", 500);
  }
}

async function loadAppliedMutationIds(db, userId, mutationIds) {
  const uniqueIds = [...new Set(mutationIds)];
  const applied = new Set();
  for (const idChunk of chunks(uniqueIds, D1_MAX_BOUND_PARAMETERS - 1)) {
    if (idChunk.length === 0) continue;
    const placeholders = idChunk.map(() => "?").join(", ");
    const result = await db.prepare(`SELECT mutation_id FROM user_ownership_mutations
      WHERE user_id = ? AND mutation_id IN (${placeholders})`).bind(userId, ...idChunk).all();
    for (const row of result.results || []) applied.add(row.mutation_id);
  }
  return applied;
}

function deleteOwnedVolumeStatements(db, userId, volumeIds) {
  const statements = [];
  for (const idChunk of chunks(volumeIds, D1_MAX_BOUND_PARAMETERS - 1)) {
    if (idChunk.length === 0) continue;
    const placeholders = idChunk.map(() => "?").join(", ");
    statements.push(db.prepare(`DELETE FROM user_owned_volumes
      WHERE user_id = ? AND volume_id IN (${placeholders})`).bind(userId, ...idChunk));
  }
  return statements;
}

function requiredDependencies(dependencies) {
  if (!dependencies?.db || typeof dependencies.db.prepare !== "function" || typeof dependencies.db.batch !== "function") {
    throw new TypeError("D1 database with batch() is required");
  }
  if (!dependencies.repository || typeof dependencies.repository.resolveRedirects !== "function"
      || typeof dependencies.repository.getRedirectsByOldIds !== "function"
      || typeof dependencies.repository.getVolumesByIds !== "function") {
    throw new TypeError("Canonical catalog repository is required");
  }
  return dependencies;
}

function requiredUserId(value) {
  if ((typeof value !== "string" && typeof value !== "number") || String(value).length === 0) {
    throw new TypeError("userId is required");
  }
  return String(value);
}

function requiredMutationId(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_MUTATION_ID_LENGTH
      || value !== value.trim() || /[\u0000-\u001f\u007f-\u009f]/u.test(value)) {
    throw ownershipError("INVALID_MUTATION_ID", 400);
  }
  return value;
}

function requiredVolumeId(value) {
  if (typeof value !== "string" || value.length > MAX_VOLUME_ID_LENGTH
      || !/^vol_[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value)) {
    throw ownershipError("INVALID_VOLUME_ID", 400);
  }
  return value;
}

function nonnegativeRevision(value) {
  const revision = Number(value ?? 0);
  if (!Number.isSafeInteger(revision) || revision < 0) throw ownershipError("OWNERSHIP_STATE_INVALID", 500);
  return revision;
}

function ownershipError(code, status) {
  const error = new Error(code);
  error.name = "CanonicalOwnershipError";
  error.code = code;
  error.status = status;
  return error;
}

function isUniquenessConflict(error) {
  return /unique|constraint/i.test(String(error?.message || error));
}

function chunks(values, size) {
  const result = [];
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size));
  return result;
}

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}
