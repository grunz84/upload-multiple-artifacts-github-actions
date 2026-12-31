import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { collectMoonArtifacts, commonAncestorDir, queryMoonProjects } from '../src/moon.mjs';

function makeTmpDir(prefix = 'upload-moon-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath, content = 'ok') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

function installFakeMoon(binDir, { response = { projects: [] }, argsLogFile }) {
  fs.mkdirSync(binDir, { recursive: true });
  const moonBin = path.join(binDir, 'moon');
  const script = [
    '#!/usr/bin/env node',
    "const fs = require('node:fs');",
    argsLogFile
      ? `fs.writeFileSync(${JSON.stringify(argsLogFile)}, JSON.stringify(process.argv.slice(2)));`
      : '',
    `process.stdout.write(${JSON.stringify(JSON.stringify(response))});`,
  ].join('\n');
  fs.writeFileSync(moonBin, script, { mode: 0o755 });
  return moonBin;
}

describe('queryMoonProjects', () => {
  it('validates task and workspaceRoot before invoking moon', () => {
    const tmp = makeTmpDir();
    try {
      assert.throws(() => queryMoonProjects(tmp, { task: '' }), /non-empty/);
      assert.throws(() => queryMoonProjects(tmp, { task: '   ' }), /non-empty/);
      assert.throws(
        () => queryMoonProjects(path.join(tmp, 'missing')),
        /Workspace directory does not exist/,
      );

      const filePath = path.join(tmp, 'file.txt');
      writeFile(filePath, 'x');
      assert.throws(() => queryMoonProjects(filePath), /not a directory/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('escapes regex metacharacters in task and omits --layer when layer is blank', () => {
    const tmp = makeTmpDir();
    const origPath = process.env.PATH;
    try {
      const binDir = path.join(tmp, 'bin');
      const argsLog = path.join(tmp, 'args.json');
      installFakeMoon(binDir, {
        response: { projects: [{ id: 'app-a', tasks: {} }] },
        argsLogFile: argsLog,
      });
      process.env.PATH = `${binDir}${path.delimiter}${origPath}`;

      const projects1 = queryMoonProjects(tmp, { layer: 'application', task: 'build.prod+v1' });
      assert.equal(projects1.length, 1);
      assert.deepEqual(JSON.parse(fs.readFileSync(argsLog, 'utf8')), [
        'query',
        'projects',
        '--layer',
        'application',
        '--tasks',
        '^build\\.prod\\+v1$',
      ]);

      queryMoonProjects(tmp, { layer: '   ', task: 'build' });
      assert.deepEqual(JSON.parse(fs.readFileSync(argsLog, 'utf8')), [
        'query',
        'projects',
        '--tasks',
        '^build$',
      ]);
    } finally {
      process.env.PATH = origPath;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('collectMoonArtifacts', () => {
  it('filters projects, sorts by id, computes rootDirectory, and deduplicates files', () => {
    const tmp = makeTmpDir();
    try {
      writeFile(path.join(tmp, 'apps/web/dist/index.html'), '<h1>web</h1>');
      writeFile(path.join(tmp, 'apps/web/dist/.well-known/assetlinks.json'), '{}');
      writeFile(path.join(tmp, 'apps/server/bin/server'), 'ELF');
      writeFile(path.join(tmp, 'apps/multi/out/a.bin'), 'A');
      writeFile(path.join(tmp, 'apps/multi/..special'), 'DOTDOT');
      writeFile(path.join(tmp, 'apps/escape/a.bin'), 'A');
      writeFile(path.join(tmp, 'apps/escape-extra/b.bin'), 'B');

      const projects = [
        {
          id: 'z-web',
          source: 'apps/web',
          tasks: {
            build: {
              outputFiles: { 'apps/web/dist': { optional: false } },
              outputGlobs: {},
              options: {},
            },
          },
        },
        {
          id: 'a-server',
          source: 'apps/server',
          tasks: {
            build: {
              outputFiles: {
                'apps/server/bin/server': { optional: false },
                'apps/server/bin/missing-optional': { optional: true },
              },
              options: {},
            },
          },
        },
        {
          id: 'm-multi',
          source: 'apps/multi',
          tasks: {
            build: {
              outputFiles: {
                'apps/multi/out/a.bin': {},
                'apps/multi/..special': {},
                'apps/multi/out': {}, // overlaps a.bin -> should deduplicate
              },
              options: {},
            },
          },
        },
        {
          id: 'e-escape',
          source: 'apps/escape',
          tasks: {
            build: {
              // Second file is in sibling prefix-collision dir apps/escape-extra
              outputFiles: {
                'apps/escape/a.bin': {},
                'apps/escape-extra/b.bin': {},
              },
              options: {},
            },
          },
        },
        {
          id: 'skip-internal',
          source: 'apps/internal',
          tasks: { build: { outputFiles: { 'apps/web/dist': {} }, options: { internal: true } } },
        },
        {
          id: 'skip-no-ci',
          source: 'apps/noci',
          tasks: { build: { outputFiles: { 'apps/web/dist': {} }, options: { runInCI: false } } },
        },
        {
          id: 'skip-ci-skip',
          source: 'apps/ciskip',
          tasks: { build: { outputFiles: { 'apps/web/dist': {} }, options: { runInCI: 'skip' } } },
        },
        {
          id: 'skip-no-outputs',
          source: 'apps/empty',
          tasks: { build: { outputFiles: {}, options: {} } },
        },
        {
          id: 'skip-all-optional-absent',
          source: 'apps/opt',
          tasks: { build: { outputFiles: { 'apps/opt/missing': { optional: true } }, options: {} } },
        },
        {
          id: 'skip-missing-task',
          source: 'apps/notask',
          tasks: {},
        },
      ];

      const artifacts = collectMoonArtifacts(projects, tmp);
      assert.deepEqual(
        artifacts.map((a) => a.name),
        ['a-server', 'e-escape', 'm-multi', 'z-web'],
      );

      // Single file -> rootDirectory is dirname
      assert.deepEqual(artifacts[0], {
        name: 'a-server',
        files: [path.join(tmp, 'apps/server/bin/server')],
        rootDirectory: path.join(tmp, 'apps/server/bin'),
      });

      // Sibling prefix-collision dir escapes project.source -> commonAncestorDir
      assert.deepEqual(artifacts[1], {
        name: 'e-escape',
        files: [
          path.join(tmp, 'apps/escape-extra/b.bin'),
          path.join(tmp, 'apps/escape/a.bin'),
        ],
        rootDirectory: path.join(tmp, 'apps'),
      });

      // Multi-output inside project.source (including "..special") -> rootDirectory is project.source, deduped
      assert.deepEqual(artifacts[2], {
        name: 'm-multi',
        files: [
          path.join(tmp, 'apps/multi/..special'),
          path.join(tmp, 'apps/multi/out/a.bin'),
        ],
        rootDirectory: path.join(tmp, 'apps/multi'),
      });

      // Single directory -> rootDirectory is directory, includes .well-known by default
      assert.deepEqual(artifacts[3], {
        name: 'z-web',
        files: [
          path.join(tmp, 'apps/web/dist/.well-known/assetlinks.json'),
          path.join(tmp, 'apps/web/dist/index.html'),
        ],
        rootDirectory: path.join(tmp, 'apps/web/dist'),
      });

      // includeHidden: false excludes .well-known
      const noHidden = collectMoonArtifacts([projects[0]], tmp, { includeHidden: false });
      assert.deepEqual(noHidden[0].files, [path.join(tmp, 'apps/web/dist/index.html')]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fails fast on outputGlobs before empty outputFiles, missing required, empty dir, broken symlinks, and cycles', () => {
    const tmp = makeTmpDir();
    try {
      // outputGlobs fails even when outputFiles is empty
      assert.throws(
        () =>
          collectMoonArtifacts(
            [
              {
                id: 'glob-app',
                source: 'apps/glob',
                tasks: {
                  build: { outputFiles: {}, outputGlobs: { 'apps/glob/*.bin': {} }, options: {} },
                },
              },
            ],
            tmp,
          ),
        /unsupported outputGlobs/,
      );

      // Missing required output
      assert.throws(
        () =>
          collectMoonArtifacts(
            [
              {
                id: 'missing-app',
                source: 'apps/missing',
                tasks: { build: { outputFiles: { 'apps/missing/out': {} }, options: {} } },
              },
            ],
            tmp,
          ),
        /missing "build" output/,
      );

      // Empty output directory
      fs.mkdirSync(path.join(tmp, 'apps/empty-out/dist'), { recursive: true });
      assert.throws(
        () =>
          collectMoonArtifacts(
            [
              {
                id: 'empty-dir-app',
                source: 'apps/empty-out',
                tasks: { build: { outputFiles: { 'apps/empty-out/dist': {} }, options: {} } },
              },
            ],
            tmp,
          ),
        /output directory is empty/,
      );

      // Broken symlink fails even when marked optional
      fs.mkdirSync(path.join(tmp, 'apps/broken'), { recursive: true });
      fs.symlinkSync(path.join(tmp, 'nonexistent'), path.join(tmp, 'apps/broken/link'));
      assert.throws(
        () =>
          collectMoonArtifacts(
            [
              {
                id: 'broken-app',
                source: 'apps/broken',
                tasks: {
                  build: { outputFiles: { 'apps/broken/link': { optional: true } }, options: {} },
                },
              },
            ],
            tmp,
          ),
        /broken symlink/,
      );

      // Symlink cycle inside output dir throws
      const cycleDir = path.join(tmp, 'apps/cycle/dist');
      fs.mkdirSync(path.join(cycleDir, 'nested'), { recursive: true });
      fs.symlinkSync(cycleDir, path.join(cycleDir, 'nested', 'loop'));
      assert.throws(
        () =>
          collectMoonArtifacts(
            [
              {
                id: 'cycle-app',
                source: 'apps/cycle',
                tasks: { build: { outputFiles: { 'apps/cycle/dist': {} }, options: {} } },
              },
            ],
            tmp,
          ),
        /Symlink cycle detected/,
      );

      // Zero artifacts returns []
      assert.deepEqual(collectMoonArtifacts([], tmp), []);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('computes commonAncestorDir accurately', () => {
    assert.equal(commonAncestorDir(['/a/b/c/f1', '/a/b/d/f2']), '/a/b');
    assert.equal(commonAncestorDir(['/a/f1', '/b/f2']), '/');
    assert.throws(() => commonAncestorDir([]), /empty/);
  });
});

describe('dist/moon/index.cjs bundle smoke tests', () => {
  it('executes standalone outside the repo without node_modules', () => {
    const bundleSrc = path.resolve(import.meta.dirname, '..', 'dist', 'moon', 'index.cjs');
    assert.ok(fs.existsSync(bundleSrc), 'dist/moon/index.cjs must exist');

    const isolated = makeTmpDir('bundle-moon-smoke-');
    try {
      const bundleCopy = path.join(isolated, 'index.cjs');
      fs.copyFileSync(bundleSrc, bundleCopy);

      const binDir = path.join(isolated, 'bin');
      const argsLog = path.join(isolated, 'moon-args.json');
      installFakeMoon(binDir, { response: { projects: [] }, argsLogFile: argsLog });

      const outputFile = path.join(isolated, 'github_output.txt');
      fs.writeFileSync(outputFile, '');

      const envBase = {
        PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
        GITHUB_WORKSPACE: isolated,
        GITHUB_OUTPUT: outputFile,
      };

      // Empty layer omits --layer; ignore mode outputs []
      execFileSync(process.execPath, [bundleCopy], {
        cwd: isolated,
        env: {
          ...envBase,
          INPUT_LAYER: '',
          INPUT_TASK: 'build',
          'INPUT_WORKING-DIRECTORY': '.',
          'INPUT_INCLUDE-HIDDEN-FILES': 'true',
          'INPUT_IF-NO-FILES-FOUND': 'ignore',
        },
        encoding: 'utf8',
      });
      assert.deepEqual(JSON.parse(fs.readFileSync(argsLog, 'utf8')), [
        'query',
        'projects',
        '--tasks',
        '^build$',
      ]);
      assert.match(fs.readFileSync(outputFile, 'utf8'), /artifacts<<.*\n\[\]\n/);

      // warn mode emits ::warning:: and outputs []
      fs.writeFileSync(outputFile, '');
      const warnStdout = execFileSync(process.execPath, [bundleCopy], {
        cwd: isolated,
        env: {
          ...envBase,
          INPUT_LAYER: 'application',
          INPUT_TASK: 'build',
          'INPUT_WORKING-DIRECTORY': '.',
          'INPUT_INCLUDE-HIDDEN-FILES': 'true',
          'INPUT_IF-NO-FILES-FOUND': 'warn',
        },
        encoding: 'utf8',
      });
      assert.match(warnStdout, /::warning::No artifacts discovered/);
      assert.match(fs.readFileSync(outputFile, 'utf8'), /artifacts<<.*\n\[\]\n/);

      // error mode exits non-zero
      assert.throws(
        () =>
          execFileSync(process.execPath, [bundleCopy], {
            cwd: isolated,
            env: {
              ...envBase,
              INPUT_LAYER: 'application',
              INPUT_TASK: 'build',
              'INPUT_WORKING-DIRECTORY': '.',
              'INPUT_INCLUDE-HIDDEN-FILES': 'true',
              'INPUT_IF-NO-FILES-FOUND': 'error',
            },
            encoding: 'utf8',
            stdio: 'pipe',
          }),
        (err) => err.status === 1 && /::error::No artifacts discovered/.test(err.stdout),
      );

      // Explicit blank task fails fast
      assert.throws(
        () =>
          execFileSync(process.execPath, [bundleCopy], {
            cwd: isolated,
            env: {
              ...envBase,
              INPUT_LAYER: 'application',
              INPUT_TASK: '   ',
              'INPUT_WORKING-DIRECTORY': '.',
              'INPUT_INCLUDE-HIDDEN-FILES': 'true',
              'INPUT_IF-NO-FILES-FOUND': 'ignore',
            },
            encoding: 'utf8',
            stdio: 'pipe',
          }),
        (err) => err.status === 1 && /::error::Input "task" must be a non-empty/.test(err.stdout),
      );
    } finally {
      fs.rmSync(isolated, { recursive: true, force: true });
    }
  });
});
