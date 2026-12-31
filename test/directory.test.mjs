import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  parseIfNoFilesFound,
  parseRetentionDays,
  uploadArtifacts,
  validateArtifactNames,
  walkDir,
} from '../src/core.mjs';
import { collectDirectoryArtifacts } from '../src/directory.mjs';

function makeTmpDir(prefix = 'upload-dir-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeFile(filePath, content = 'ok') {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
}

describe('core helpers', () => {
  it('parses retention-days within 1..90 and rejects invalid values', () => {
    assert.equal(parseRetentionDays(''), undefined);
    assert.equal(parseRetentionDays('   '), undefined);
    assert.equal(parseRetentionDays(undefined), undefined);
    assert.equal(parseRetentionDays(null), undefined);
    assert.equal(parseRetentionDays('1'), 1);
    assert.equal(parseRetentionDays('7'), 7);
    assert.equal(parseRetentionDays(' 90 '), 90);

    for (const bad of ['0', '91', '-1', '7.5', 'abc', '7d', '1e2']) {
      assert.throws(() => parseRetentionDays(bad), /Invalid retention-days/);
    }
  });

  it('parses if-no-files-found and rejects unknown modes', () => {
    assert.equal(parseIfNoFilesFound('error'), 'error');
    assert.equal(parseIfNoFilesFound('warn'), 'warn');
    assert.equal(parseIfNoFilesFound(' ignore '), 'ignore');

    for (const bad of ['', 'fail', 'skip', 'ERROR']) {
      assert.throws(() => parseIfNoFilesFound(bad), /Invalid if-no-files-found/);
    }
  });

  it('validates artifact names upfront for empty, duplicate, and forbidden characters', () => {
    assert.doesNotThrow(() =>
      validateArtifactNames([{ name: 'echo-web' }, { name: 'hello.txt' }, { name: 'pkg_v1' }]),
    );

    assert.throws(() => validateArtifactNames([{ name: '' }]), /non-empty/);
    assert.throws(() => validateArtifactNames([{ name: '   ' }]), /non-empty/);
    assert.throws(
      () => validateArtifactNames([{ name: 'dup' }, { name: 'dup' }]),
      /Duplicate artifact name/,
    );

    for (const ch of ['"', ':', '<', '>', '|', '*', '?', '\\', '/', '\r', '\n']) {
      assert.throws(
        () => validateArtifactNames([{ name: `bad${ch}name` }]),
        /Invalid artifact name/,
      );
    }
  });

  it('walkDir handles hidden files, diamond symlinks, broken symlinks, and symlink cycles', () => {
    const tmp = makeTmpDir();
    try {
      writeFile(path.join(tmp, 'root', 'b.txt'));
      writeFile(path.join(tmp, 'root', 'a.txt'));
      writeFile(path.join(tmp, 'root', '.hidden'));
      writeFile(path.join(tmp, 'root', '.secret', 'inside.txt'));
      writeFile(path.join(tmp, 'shared', 'leaf.txt'));

      // Diamond symlinks (two sibling symlinks to the same non-ancestor dir) are NOT a cycle.
      fs.symlinkSync(path.join(tmp, 'shared'), path.join(tmp, 'root', 'link1'));
      fs.symlinkSync(path.join(tmp, 'shared'), path.join(tmp, 'root', 'link2'));

      const visible = walkDir(path.join(tmp, 'root'), { includeHidden: false });
      assert.deepEqual(visible, [
        path.join(tmp, 'root', 'a.txt'),
        path.join(tmp, 'root', 'b.txt'),
        path.join(tmp, 'root', 'link1', 'leaf.txt'),
        path.join(tmp, 'root', 'link2', 'leaf.txt'),
      ]);

      const withHidden = walkDir(path.join(tmp, 'root'), { includeHidden: true });
      assert.equal(withHidden.length, 6);
      assert.ok(withHidden.includes(path.join(tmp, 'root', '.hidden')));
      assert.ok(withHidden.includes(path.join(tmp, 'root', '.secret', 'inside.txt')));

      // Broken symlink throws.
      const brokenDir = path.join(tmp, 'broken');
      fs.mkdirSync(brokenDir);
      fs.symlinkSync(path.join(tmp, 'does-not-exist'), path.join(brokenDir, 'dangling'));
      assert.throws(() => walkDir(brokenDir), /ENOENT/);

      // Symlink cycle throws.
      const cycleDir = path.join(tmp, 'cycle');
      fs.mkdirSync(path.join(cycleDir, 'sub'), { recursive: true });
      fs.symlinkSync(cycleDir, path.join(cycleDir, 'sub', 'loop'));
      assert.throws(() => walkDir(cycleDir), /Symlink cycle detected/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('uploadArtifacts validates upfront before uploading and forwards retentionDays only when defined', async () => {
    const calls = [];
    const logs = [];
    const client = {
      async uploadArtifact(...args) {
        calls.push(args);
        return { id: calls.length * 10, size: 123 };
      },
    };

    // Invalid second name prevents first upload from starting.
    await assert.rejects(
      () =>
        uploadArtifacts(
          [
            { name: 'good', files: ['/a'], rootDirectory: '/' },
            { name: 'bad:name', files: ['/b'], rootDirectory: '/' },
          ],
          { artifactClient: client, log: (m) => logs.push(m) },
        ),
      /Invalid artifact name/,
    );
    assert.equal(calls.length, 0);

    // Without retentionDays: 4th argument is omitted.
    const resNoRetention = await uploadArtifacts(
      [{ name: 'alpha', files: ['/tmp/a.txt'], rootDirectory: '/tmp' }],
      { artifactClient: client, log: (m) => logs.push(m) },
    );
    assert.deepEqual(resNoRetention, [{ name: 'alpha', id: 10, size: 123 }]);
    assert.equal(calls[0].length, 3);
    assert.match(logs[0], /Uploaded "alpha": 1 file\(s\), id=10, size=123/);

    // With retentionDays: 4th argument has { retentionDays }.
    const resWithRetention = await uploadArtifacts(
      [{ name: 'beta', files: ['/tmp/b.txt', '/tmp/c.txt'], rootDirectory: '/tmp' }],
      { artifactClient: client, retentionDays: 7, log: (m) => logs.push(m) },
    );
    assert.deepEqual(resWithRetention, [{ name: 'beta', id: 20, size: 123 }]);
    assert.equal(calls[1].length, 4);
    assert.deepEqual(calls[1][3], { retentionDays: 7 });
  });
});

describe('collectDirectoryArtifacts', () => {
  it('discovers immediate child files and subdirectories sorted by name', () => {
    const tmp = makeTmpDir();
    try {
      const base = path.join(tmp, 'out');
      writeFile(path.join(base, 'z-file.txt'), 'hello');
      writeFile(path.join(base, 'a-bundle', 'index.html'), '<h1>hi</h1>');
      writeFile(path.join(base, 'a-bundle', 'assets', 'app.js'), 'console.log(1)');
      writeFile(path.join(base, 'a-bundle', '.hidden-nested'), 'secret');
      writeFile(path.join(base, '.dotfile'), 'dot');
      writeFile(path.join(base, '.dotdir', 'f.txt'), 'dotdir');

      const visible = collectDirectoryArtifacts('out', { workspaceRoot: tmp });
      assert.deepEqual(visible, [
        {
          name: 'a-bundle',
          files: [
            path.join(base, 'a-bundle', 'assets', 'app.js'),
            path.join(base, 'a-bundle', 'index.html'),
          ],
          rootDirectory: path.join(base, 'a-bundle'),
        },
        {
          name: 'z-file.txt',
          files: [path.join(base, 'z-file.txt')],
          rootDirectory: base,
        },
      ]);

      const withHidden = collectDirectoryArtifacts('out', {
        workspaceRoot: tmp,
        includeHidden: true,
      });
      assert.deepEqual(
        withHidden.map((a) => a.name),
        ['.dotdir', '.dotfile', 'a-bundle', 'z-file.txt'],
      );
      const bundle = withHidden.find((a) => a.name === 'a-bundle');
      assert.ok(bundle.files.includes(path.join(base, 'a-bundle', '.hidden-nested')));
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('handles missing base path, non-directory base path, empty child dir, and broken symlinks', () => {
    const tmp = makeTmpDir();
    try {
      assert.throws(() => collectDirectoryArtifacts('   ', { workspaceRoot: tmp }), /non-empty/);
      assert.deepEqual(collectDirectoryArtifacts('missing', { workspaceRoot: tmp }), []);

      const filePath = path.join(tmp, 'not-a-dir.txt');
      writeFile(filePath, 'nope');
      assert.throws(() => collectDirectoryArtifacts(filePath), /not a directory/);

      const brokenBase = path.join(tmp, 'broken-base');
      fs.symlinkSync(path.join(tmp, 'nowhere'), brokenBase);
      assert.throws(() => collectDirectoryArtifacts(brokenBase), /ENOENT/);

      const emptyBase = path.join(tmp, 'empty-base');
      fs.mkdirSync(emptyBase);
      assert.deepEqual(collectDirectoryArtifacts(emptyBase), []);

      const withEmptyChild = path.join(tmp, 'with-empty-child');
      fs.mkdirSync(path.join(withEmptyChild, 'empty-sub'), { recursive: true });
      assert.throws(() => collectDirectoryArtifacts(withEmptyChild), /contains no files/);

      const withBrokenChild = path.join(tmp, 'with-broken-child');
      fs.mkdirSync(withBrokenChild);
      fs.symlinkSync(path.join(tmp, 'missing-target'), path.join(withBrokenChild, 'bad-link'));
      assert.throws(() => collectDirectoryArtifacts(withBrokenChild), /ENOENT/);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe('dist/directory/index.cjs bundle smoke tests', () => {
  it('executes standalone outside the repo without node_modules', () => {
    const bundleSrc = path.resolve(import.meta.dirname, '..', 'dist', 'directory', 'index.cjs');
    assert.ok(fs.existsSync(bundleSrc), 'dist/directory/index.cjs must exist');

    const isolated = makeTmpDir('bundle-dir-smoke-');
    try {
      const bundleCopy = path.join(isolated, 'index.cjs');
      fs.copyFileSync(bundleSrc, bundleCopy);

      const outputFile = path.join(isolated, 'github_output.txt');
      fs.writeFileSync(outputFile, '');

      // ignore mode succeeds with artifacts=[]
      execFileSync(process.execPath, [bundleCopy], {
        cwd: isolated,
        env: {
          PATH: process.env.PATH,
          GITHUB_WORKSPACE: isolated,
          GITHUB_OUTPUT: outputFile,
          INPUT_PATH: 'does-not-exist',
          'INPUT_INCLUDE-HIDDEN-FILES': 'false',
          'INPUT_IF-NO-FILES-FOUND': 'ignore',
        },
        encoding: 'utf8',
      });
      assert.match(fs.readFileSync(outputFile, 'utf8'), /artifacts<<.*\n\[\]\n/);

      // warn mode succeeds and prints ::warning::
      fs.writeFileSync(outputFile, '');
      const warnStdout = execFileSync(process.execPath, [bundleCopy], {
        cwd: isolated,
        env: {
          PATH: process.env.PATH,
          GITHUB_WORKSPACE: isolated,
          GITHUB_OUTPUT: outputFile,
          INPUT_PATH: 'does-not-exist',
          'INPUT_INCLUDE-HIDDEN-FILES': 'false',
          'INPUT_IF-NO-FILES-FOUND': 'warn',
        },
        encoding: 'utf8',
      });
      assert.match(warnStdout, /::warning::No artifacts found/);
      assert.match(fs.readFileSync(outputFile, 'utf8'), /artifacts<<.*\n\[\]\n/);

      // error mode exits non-zero
      assert.throws(
        () =>
          execFileSync(process.execPath, [bundleCopy], {
            cwd: isolated,
            env: {
              PATH: process.env.PATH,
              GITHUB_WORKSPACE: isolated,
              GITHUB_OUTPUT: outputFile,
              INPUT_PATH: 'does-not-exist',
              'INPUT_INCLUDE-HIDDEN-FILES': 'false',
              'INPUT_IF-NO-FILES-FOUND': 'error',
            },
            encoding: 'utf8',
            stdio: 'pipe',
          }),
        (err) => err.status === 1 && /::error::No artifacts found/.test(err.stdout),
      );

      // invalid boolean input rejected by core.getBooleanInput
      assert.throws(
        () =>
          execFileSync(process.execPath, [bundleCopy], {
            cwd: isolated,
            env: {
              PATH: process.env.PATH,
              GITHUB_WORKSPACE: isolated,
              GITHUB_OUTPUT: outputFile,
              INPUT_PATH: 'does-not-exist',
              'INPUT_INCLUDE-HIDDEN-FILES': 'maybe',
              'INPUT_IF-NO-FILES-FOUND': 'ignore',
            },
            encoding: 'utf8',
            stdio: 'pipe',
          }),
        (err) => err.status === 1 && /::error::/.test(err.stdout),
      );
    } finally {
      fs.rmSync(isolated, { recursive: true, force: true });
    }
  });
});
