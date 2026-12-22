import { rm } from 'fs/promises';
import * as path from 'path';
import { nodeFunctionFiles, resetFakeGithub, seedRepo, setWorkflowRun } from './helpers/fakegithub';
import { E2E_USER, PRESEEDED_FUNC_NAME, PRESEEDED_FUNC_NAMESPACE } from './helpers/constants';

// Force a fresh login on every run to avoid stale CSRF tokens when switching clusters.
export default async function globalSetup() {
  const authDir = path.join(__dirname, '../.e2e/auth');
  await rm(authDir, { recursive: true, force: true });

  await resetFakeGithub();
  await seedRepo(
    E2E_USER,
    PRESEEDED_FUNC_NAME,
    'main',
    ['serverless-function'],
    nodeFunctionFiles(PRESEEDED_FUNC_NAME, PRESEEDED_FUNC_NAMESPACE),
  );
  // A repo created by the console always has a finished first run: the initial
  // push triggers the workflow. Deploy stays disabled until a run has finished.
  await setWorkflowRun(E2E_USER, PRESEEDED_FUNC_NAME, 'main', {
    status: 'completed',
    conclusion: 'success',
  });
}
