import { existsSync, readFileSync } from 'fs';
import * as path from 'path';
import { FAKE_GH_PAT } from './constants';

interface DevEnv {
  fakeGithubPort?: number;
  clusterID?: string;
}

function readDevEnv(): DevEnv {
  const devEnvPath = path.join(__dirname, '../../.dev-env.json');
  if (!existsSync(devEnvPath)) {
    throw new Error(
      '.dev-env.json not found. Is the development environment running? Start with: make dev-fake-gh',
    );
  }
  return JSON.parse(readFileSync(devEnvPath, 'utf-8'));
}

export function fakeGithubUrl(): string {
  if (process.env.FAKE_GITHUB_URL) return process.env.FAKE_GITHUB_URL;
  const env = readDevEnv();
  if (!env.fakeGithubPort) {
    throw new Error('fakeGithubPort not found in .dev-env.json. Start dev with: make dev-fake-gh');
  }
  return `http://localhost:${env.fakeGithubPort}`;
}

export function clusterID(): string {
  if (process.env.CLUSTER_ID) return process.env.CLUSTER_ID;
  const env = readDevEnv();
  if (!env.clusterID) {
    throw new Error('clusterID not found in .dev-env.json. Start dev with: make dev-fake-gh');
  }
  return env.clusterID;
}

export interface SeedFile {
  path: string;
  mode: string;
  content: string;
}

// nodeFunctionFiles returns the standard func.yaml + handler seed for a Node
// function, shared by every test that seeds a basic function repo.
export function nodeFunctionFiles(name: string, namespace: string): SeedFile[] {
  return [
    {
      path: 'func.yaml',
      mode: '100644',
      content: `name: ${name}\nruntime: node\nnamespace: ${namespace}\n`,
    },
    {
      path: 'index.js',
      mode: '100644',
      content: 'module.exports = async (context) => context;',
    },
  ];
}

export async function seedRepo(
  owner: string,
  name: string,
  branch: string,
  topics: string[],
  files: SeedFile[],
  variables?: Record<string, string>,
): Promise<void> {
  const url = fakeGithubUrl();
  const kubeconfigExpireAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const mergedVariables = {
    CLUSTER_ID: clusterID(),
    KUBECONFIG_EXPIRE_AT: kubeconfigExpireAt,
    ...variables,
  };
  const resp = await fetch(`${url}/_admin/seed`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ owner, repo: name, branch, topics, files, variables: mergedVariables }),
  });
  if (!resp.ok) {
    throw new Error(
      `Failed to seed repo ${owner}/${name} in fake GitHub: ${resp.status} ${await resp.text()}`,
    );
  }
}

export async function getRepoVariable(
  owner: string,
  name: string,
  variable: string,
): Promise<string> {
  const url = fakeGithubUrl();
  const resp = await fetch(`${url}/repos/${owner}/${name}/actions/variables/${variable}`, {
    headers: { Authorization: `token ${FAKE_GH_PAT}` },
  });
  if (!resp.ok) {
    throw new Error(
      `Failed to read variable ${variable} for ${owner}/${name} in fake GitHub: ${resp.status} ${await resp.text()}`,
    );
  }
  const body = (await resp.json()) as { name: string; value: string };
  return body.value;
}

export async function resetFakeGithub(): Promise<void> {
  const url = fakeGithubUrl();
  const resp = await fetch(`${url}/_admin/reset`, { method: 'POST' });
  if (!resp.ok) {
    throw new Error(`Failed to reset fake GitHub: ${resp.status} ${await resp.text()}`);
  }
}

export async function deleteRepoOnFakeGithub(owner: string, name: string): Promise<void> {
  const url = fakeGithubUrl();
  const resp = await fetch(`${url}/repos/${owner}/${name}`, {
    method: 'DELETE',
    headers: { Authorization: `token ${FAKE_GH_PAT}` },
  });
  if (!resp.ok) {
    throw new Error(
      `Failed to delete repo ${owner}/${name} in fake GitHub: ${resp.status} ${await resp.text()}`,
    );
  }
}

interface WorkflowRunInput {
  headSha?: string;
  status: string; // queued | in_progress | completed
  conclusion?: string; // success | failure | ...
}

export async function setWorkflowRun(
  owner: string,
  name: string,
  branch: string,
  run: WorkflowRunInput,
): Promise<void> {
  const url = fakeGithubUrl();
  const resp = await fetch(`${url}/_admin/actions/runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      owner,
      repo: name,
      branch,
      headSha: run.headSha ?? '',
      status: run.status,
      conclusion: run.conclusion ?? '',
    }),
  });
  if (!resp.ok) {
    throw new Error(
      `Failed to set workflow run for ${owner}/${name} in fake GitHub: ${resp.status} ${await resp.text()}`,
    );
  }
}

export interface DispatchRecord {
  owner: string;
  repo: string;
  workflow: string;
  ref: string;
}

export async function getDispatches(): Promise<DispatchRecord[]> {
  const url = fakeGithubUrl();
  const resp = await fetch(`${url}/_admin/dispatches`);
  if (!resp.ok) {
    throw new Error(
      `Failed to read dispatches from fake GitHub: ${resp.status} ${await resp.text()}`,
    );
  }
  return resp.json();
}
