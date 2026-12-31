import path from 'node:path';
import * as core from '@actions/core';
import { DefaultArtifactClient } from '@actions/artifact';
import { parseIfNoFilesFound, parseRetentionDays, uploadArtifacts } from './core.mjs';
import { collectMoonArtifacts, queryMoonProjects } from './moon.mjs';

async function run() {
  const layer =
    process.env['INPUT_LAYER'] === undefined ? 'application' : core.getInput('layer');
  const task = process.env['INPUT_TASK'] === undefined ? 'build' : core.getInput('task');
  const workingDirectory =
    process.env['INPUT_WORKING-DIRECTORY'] === undefined
      ? '.'
      : core.getInput('working-directory');
  const retentionDays = parseRetentionDays(core.getInput('retention-days'));
  const includeHiddenRaw = core.getInput('include-hidden-files');
  const includeHidden =
    includeHiddenRaw === '' ? true : core.getBooleanInput('include-hidden-files');
  const ifNoFilesFound = parseIfNoFilesFound(
    process.env['INPUT_IF-NO-FILES-FOUND'] === undefined
      ? 'error'
      : core.getInput('if-no-files-found'),
  );

  const baseDir = process.env.GITHUB_WORKSPACE || process.cwd();
  const workspaceRoot = path.resolve(baseDir, workingDirectory);

  const projects = queryMoonProjects(workspaceRoot, { layer, task });
  const artifacts = collectMoonArtifacts(projects, workspaceRoot, { task, includeHidden });

  if (artifacts.length === 0) {
    const message = `No artifacts discovered for Moon task "${task}"`;
    if (ifNoFilesFound === 'error') {
      core.setFailed(message);
      return;
    }
    if (ifNoFilesFound === 'warn') {
      core.warning(message);
    }
    core.setOutput('artifacts', '[]');
    return;
  }

  const uploaded = await uploadArtifacts(artifacts, {
    artifactClient: new DefaultArtifactClient(),
    retentionDays,
    log: (msg) => core.info(msg),
  });
  core.setOutput('artifacts', JSON.stringify(uploaded));
}

run().catch((error) => {
  core.setFailed(error instanceof Error ? error.message : String(error));
});
