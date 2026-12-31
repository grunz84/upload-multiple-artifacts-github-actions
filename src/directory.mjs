import fs from 'node:fs';
import path from 'node:path';
import { compareCodepoints, walkDir } from './core.mjs';

export function collectDirectoryArtifacts(
  basePath,
  { workspaceRoot = process.cwd(), includeHidden = false } = {},
) {
  if (typeof basePath !== 'string' || basePath.trim() === '') {
    throw new Error('Input "path" must be a non-empty string');
  }

  const absBase = path.resolve(workspaceRoot, basePath.trim());

  // Check lstatSync first so a missing path returns [] while a broken symlink throws via statSync.
  try {
    fs.lstatSync(absBase);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return [];
    }
    throw err;
  }

  const baseStat = fs.statSync(absBase);
  if (!baseStat.isDirectory()) {
    throw new Error(`Artifact path is not a directory: ${absBase}`);
  }

  const entries = fs
    .readdirSync(absBase, { withFileTypes: true })
    .sort((a, b) => compareCodepoints(a.name, b.name));

  const artifacts = [];
  for (const entry of entries) {
    if (!includeHidden && entry.name.startsWith('.')) {
      continue;
    }

    const entryPath = path.join(absBase, entry.name);
    // Resolve symlinks via statSync so broken symlinks throw.
    const stat = fs.statSync(entryPath);

    if (stat.isFile()) {
      artifacts.push({
        name: entry.name,
        files: [path.resolve(entryPath)],
        rootDirectory: absBase,
      });
    } else if (stat.isDirectory()) {
      const files = walkDir(entryPath, { includeHidden });
      if (files.length === 0) {
        throw new Error(`Artifact directory "${entry.name}" (${entryPath}) contains no files`);
      }
      artifacts.push({
        name: entry.name,
        files,
        rootDirectory: path.resolve(entryPath),
      });
    } else {
      throw new Error(`Unsupported filesystem entry "${entry.name}" at ${entryPath}`);
    }
  }

  return artifacts;
}
