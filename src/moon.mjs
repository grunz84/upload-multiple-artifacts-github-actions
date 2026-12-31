import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { compareCodepoints, walkDir } from './core.mjs';

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isPathWithin(parentDir, targetPath) {
  const rel = path.relative(parentDir, targetPath);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

export function commonAncestorDir(filePaths) {
  if (filePaths.length === 0) {
    throw new Error('Cannot compute common ancestor directory for empty file list');
  }

  const splitDirs = filePaths.map((filePath) => {
    const dir = path.dirname(path.resolve(filePath));
    const parsed = path.parse(dir);
    const segments = dir.slice(parsed.root.length).split(path.sep).filter(Boolean);
    return { root: parsed.root, segments };
  });

  const firstRoot = splitDirs[0].root;
  if (splitDirs.some((entry) => entry.root !== firstRoot)) {
    throw new Error('Cannot compute common ancestor directory across different filesystem roots');
  }

  let common = splitDirs[0].segments;
  for (let i = 1; i < splitDirs.length; i += 1) {
    const next = splitDirs[i].segments;
    let idx = 0;
    while (idx < common.length && idx < next.length && common[idx] === next[idx]) {
      idx += 1;
    }
    common = common.slice(0, idx);
  }

  return path.join(firstRoot, ...common);
}

export function queryMoonProjects(workspaceRoot, { layer = 'application', task = 'build' } = {}) {
  const trimmedTask = typeof task === 'string' ? task.trim() : '';
  if (!trimmedTask) {
    throw new Error('Input "task" must be a non-empty string');
  }

  let workspaceStat;
  try {
    workspaceStat = fs.statSync(workspaceRoot);
  } catch (err) {
    throw new Error(`Workspace directory does not exist: ${workspaceRoot}`, { cause: err });
  }
  if (!workspaceStat.isDirectory()) {
    throw new Error(`Workspace path is not a directory: ${workspaceRoot}`);
  }

  const args = ['query', 'projects'];
  const trimmedLayer = typeof layer === 'string' ? layer.trim() : '';
  if (trimmedLayer) {
    args.push('--layer', trimmedLayer);
  }
  args.push('--tasks', `^${escapeRegex(trimmedTask)}$`);

  const stdout = execFileSync('moon', args, {
    cwd: workspaceRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });

  return JSON.parse(stdout).projects ?? [];
}

function normalizeOutputEntries(outputFiles) {
  if (!outputFiles) {
    return [];
  }
  if (Array.isArray(outputFiles)) {
    return outputFiles.map((entry) =>
      typeof entry === 'string' ? [entry, {}] : [entry.path, entry],
    );
  }
  return Object.entries(outputFiles);
}

export function collectMoonArtifacts(
  projects,
  workspaceRoot,
  { task = 'build', includeHidden = true } = {},
) {
  const trimmedTask = typeof task === 'string' ? task.trim() : '';
  if (!trimmedTask) {
    throw new Error('Input "task" must be a non-empty string');
  }

  const sortedProjects = [...projects].sort((a, b) =>
    compareCodepoints(String(a?.id ?? ''), String(b?.id ?? '')),
  );

  const artifacts = [];
  for (const project of sortedProjects) {
    const taskConfig = project?.tasks?.[trimmedTask];
    const opts = taskConfig?.options;
    if (
      !taskConfig ||
      opts?.internal === true ||
      opts?.runInCI === false ||
      opts?.runInCI === 'skip'
    ) {
      continue;
    }

    // Fail fast on unsupported outputGlobs before checking for empty outputFiles.
    if (Object.keys(taskConfig.outputGlobs ?? {}).length > 0) {
      throw new Error(
        `Project "${project.id}" task "${trimmedTask}" uses unsupported outputGlobs`,
      );
    }

    const outputEntries = normalizeOutputEntries(taskConfig.outputFiles);
    if (outputEntries.length === 0) {
      continue;
    }

    const rawFiles = [];
    const present = [];

    for (const [relPath, meta] of outputEntries) {
      const absPath = path.resolve(workspaceRoot, relPath);

      // Distinguish truly missing optional outputs from broken symlinks.
      let exists = true;
      try {
        fs.lstatSync(absPath);
      } catch (err) {
        if (err && err.code === 'ENOENT') {
          exists = false;
        } else {
          throw err;
        }
      }

      if (!exists) {
        if (meta?.optional === true) {
          continue;
        }
        throw new Error(`Project "${project.id}" missing "${trimmedTask}" output: ${relPath}`);
      }

      let stat;
      try {
        stat = fs.statSync(absPath);
      } catch (err) {
        throw new Error(
          `Project "${project.id}" broken symlink or unreadable "${trimmedTask}" output: ${relPath}`,
          { cause: err },
        );
      }

      if (stat.isDirectory()) {
        const dirFiles = walkDir(absPath, { includeHidden });
        if (dirFiles.length === 0) {
          throw new Error(
            `Project "${project.id}" "${trimmedTask}" output directory is empty: ${relPath}`,
          );
        }
        rawFiles.push(...dirFiles);
        present.push({ absPath, isDir: true });
      } else if (stat.isFile()) {
        rawFiles.push(absPath);
        present.push({ absPath, isDir: false });
      } else {
        throw new Error(
          `Project "${project.id}" unsupported "${trimmedTask}" output type: ${relPath}`,
        );
      }
    }

    // Skip cleanly when every declared output was optional and absent.
    if (present.length === 0) {
      continue;
    }

    const files = [...new Set(rawFiles)].sort(compareCodepoints);
    const sourceDir =
      typeof project.source === 'string' ? path.resolve(workspaceRoot, project.source) : null;

    const rootDirectory =
      present.length === 1
        ? present[0].isDir
          ? present[0].absPath
          : path.dirname(present[0].absPath)
        : sourceDir && files.every((f) => isPathWithin(sourceDir, f))
          ? sourceDir
          : commonAncestorDir(files);

    artifacts.push({
      name: project.id,
      files,
      rootDirectory,
    });
  }

  return artifacts;
}
