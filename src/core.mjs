import fs from 'node:fs';
import path from 'node:path';

// GitHub Actions forbids these characters in artifact names:
// ", :, <, >, |, *, ?, \, /, \r, \n
const INVALID_ARTIFACT_NAME_RE = /[":<>|*?/\\\r\n]/;

const VALID_IF_NO_FILES_FOUND = new Set(['error', 'warn', 'ignore']);

export function compareCodepoints(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function walkDir(dir, { includeHidden = false } = {}, visited = new Set()) {
  const realDir = fs.realpathSync(dir);
  if (visited.has(realDir)) {
    throw new Error(`Symlink cycle detected at "${dir}" (resolves to "${realDir}")`);
  }

  const branchVisited = new Set(visited);
  branchVisited.add(realDir);

  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => compareCodepoints(a.name, b.name));

  const files = [];
  for (const entry of entries) {
    if (!includeHidden && entry.name.startsWith('.')) {
      continue;
    }

    const fullPath = path.join(dir, entry.name);
    // Always follow symlinks via statSync so broken symlinks fail fast.
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) {
      files.push(...walkDir(fullPath, { includeHidden }, branchVisited));
    } else if (stat.isFile()) {
      files.push(path.resolve(fullPath));
    }
  }

  return files.sort(compareCodepoints);
}

export function parseRetentionDays(raw) {
  if (raw === undefined || raw === null) {
    return undefined;
  }

  const trimmed = String(raw).trim();
  if (trimmed === '') {
    return undefined;
  }

  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Invalid retention-days "${raw}": must be an integer between 1 and 90`);
  }

  const days = Number(trimmed);
  if (!Number.isSafeInteger(days) || days < 1 || days > 90) {
    throw new Error(`Invalid retention-days "${raw}": must be an integer between 1 and 90`);
  }

  return days;
}

export function parseIfNoFilesFound(raw) {
  const value = String(raw ?? '').trim();
  if (!VALID_IF_NO_FILES_FOUND.has(value)) {
    throw new Error(
      `Invalid if-no-files-found "${raw}": expected one of "error", "warn", or "ignore"`,
    );
  }
  return value;
}

export function validateArtifactNames(artifacts) {
  const seen = new Set();
  for (const artifact of artifacts) {
    const name = artifact?.name;
    if (typeof name !== 'string' || name.trim().length === 0) {
      throw new Error('Artifact name must be a non-empty string');
    }
    if (INVALID_ARTIFACT_NAME_RE.test(name)) {
      throw new Error(
        `Invalid artifact name "${name}": must not contain ", :, <, >, |, *, ?, \\, /, CR, or LF`,
      );
    }
    if (seen.has(name)) {
      throw new Error(`Duplicate artifact name "${name}"`);
    }
    seen.add(name);
  }
}

export async function uploadArtifacts(artifacts, { artifactClient, retentionDays, log = () => {} }) {
  validateArtifactNames(artifacts);

  const uploaded = [];
  for (const { name, files, rootDirectory } of artifacts) {
    const result =
      retentionDays !== undefined
        ? await artifactClient.uploadArtifact(name, files, rootDirectory, { retentionDays })
        : await artifactClient.uploadArtifact(name, files, rootDirectory);

    const id = result?.id ?? null;
    const size = result?.size ?? null;
    log(`Uploaded "${name}": ${files.length} file(s), id=${id ?? 'n/a'}, size=${size ?? 'n/a'}`);
    uploaded.push({ name, id, size });
  }

  return uploaded;
}
