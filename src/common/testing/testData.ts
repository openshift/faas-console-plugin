import { FunctionMetadata } from '../types';

export function functionMetadata({
  repoName = 'my-func',
  name = repoName,
  project = 'demo',
  runtime = 'go',
  error,
}: {
  repoName?: string;
  name?: string;
  project?: string;
  runtime?: string;
  error?: string;
} = {}): FunctionMetadata {
  return {
    owner: 'twoGiants',
    repoName,
    repoURL: `https://github.com/twoGiants/${repoName}`,
    defaultBranch: 'main',
    name,
    namespace: project,
    runtime,
    source: 'repo',
    error,
  };
}
