import * as core from '@actions/core';
import { DefaultArtifactClient } from '@actions/artifact';
import { parseIfNoFilesFound, parseRetentionDays, uploadArtifacts } from './core.mjs';
import { collectDirectoryArtifacts } from './directory.mjs';

async function run() {
  const basePath = core.getInput('path', { required: true });
  const retentionDays = parseRetentionDays(core.getInput('retention-days'));
  const includeHiddenRaw = core.getInput('include-hidden-files');
  const includeHidden =
    includeHiddenRaw === '' ? false : core.getBooleanInput('include-hidden-files');
  const ifNoFilesFound = parseIfNoFilesFound(
    process.env['INPUT_IF-NO-FILES-FOUND'] === undefined
      ? 'error'
      : core.getInput('if-no-files-found'),
  );

  const workspaceRoot = process.env.GITHUB_WORKSPACE || process.cwd();
  const artifacts = collectDirectoryArtifacts(basePath, { workspaceRoot, includeHidden });

  if (artifacts.length === 0) {
    const message = `No artifacts found in "${basePath}"`;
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
