import { K8sResourceKind, WatchK8sResource } from '@openshift-console/dynamic-plugin-sdk';
import { HttpError } from '@openshift-console/dynamic-plugin-sdk/lib/utils/error/http-error';
import { ReactNode, useSyncExternalStore } from 'react';
import { FUNCTION_NAME_LABEL, REVISION_LABEL } from '../types';

// The real SDK class, re-exported so vi.mock factories can provide it under
// the same name the SDK exports (tests that mock the SDK module must supply
// every export the production code imports, this one included).
export { HttpError };

// START: global helpers -------------------------------------------------------
export function reset() {
  setWatchFixtures({});
  setActiveProject('demo');
}
// END: global helpers ---------------------------------------------------------

// START: consoleFetch / consoleFetchJSON stubs ---------------------------------
// These bridge the SDK's console fetch wrappers to real fetch so MSW can
// intercept. Mocking at this boundary keeps httpClient.ts (auth-expiry
// events, header handling, error mapping) in the test path.

export async function consoleFetchStub(url: string, options?: RequestInit): Promise<Response> {
  const res = await fetch(new URL(url, 'http://localhost').href, options);
  if (res.ok) return res;

  const json = await res.json().catch(() => undefined);
  throw new HttpError(json?.message ?? res.statusText, res.status, res, json);
}

export async function consoleFetchJSONStub<T>(
  url: string,
  method = 'GET',
  options?: RequestInit,
): Promise<T> {
  const res = await consoleFetchStub(url, { ...options, method });
  return res.json();
}
// END: consoleFetch / consoleFetchJSON stubs -----------------------------------

// START: useK8sWatchResourceStub ----------------------------------------------
type WatchFixtures = {
  knSvcs: K8sResourceKind[];
  deps: K8sResourceKind[];
  secrets: K8sResourceKind[];
  configMaps: K8sResourceKind[];
  knLoaded?: boolean;
  depLoaded?: boolean;
  secretLoaded?: boolean;
  cmLoaded?: boolean;
  knError?: Error;
  depError?: Error;
  secretError?: Error;
  cmError?: Error;
};

const watchFixtures: WatchFixtures = {
  knSvcs: [],
  deps: [],
  secrets: [],
  configMaps: [],
  knLoaded: true,
  depLoaded: true,
  secretLoaded: true,
  cmLoaded: true,
};

export function setWatchFixtures(opts: Partial<WatchFixtures>) {
  watchFixtures.knSvcs = opts.knSvcs ?? [];
  watchFixtures.deps = opts.deps ?? [];
  watchFixtures.secrets = opts.secrets ?? [];
  watchFixtures.configMaps = opts.configMaps ?? [];
  watchFixtures.knLoaded = opts.knLoaded ?? true;
  watchFixtures.depLoaded = opts.depLoaded ?? true;
  watchFixtures.secretLoaded = opts.secretLoaded ?? true;
  watchFixtures.cmLoaded = opts.cmLoaded ?? true;
  watchFixtures.knError = opts.knError;
  watchFixtures.depError = opts.depError;
  watchFixtures.secretError = opts.secretError;
  watchFixtures.cmError = opts.cmError;
}

export function funcFixture(name: string): Partial<WatchFixtures> {
  return {
    knSvcs: [ksvcFixture(name, 'True')],
    deps: [deploymentFixture(name, 1, 1)],
  };
}

export function ksvcFixture(
  name: string,
  readyStatus: string,
  project = 'demo',
  url = `https://${name}-${project}.apps.example.com`,
  revision = `${name}-00001`,
): K8sResourceKind {
  return {
    apiVersion: 'serving.knative.dev/v1',
    kind: 'Service',
    metadata: {
      name,
      namespace: project,
      labels: { [FUNCTION_NAME_LABEL]: name },
    },
    status: {
      url,
      latestReadyRevisionName: revision,
      conditions: [{ type: 'Ready', status: readyStatus }],
    },
  };
}

export function deploymentFixture(
  name: string,
  specReplicas: number,
  readyReplicas: number,
  project = 'demo',
  revision = `${name}-00001`,
): K8sResourceKind {
  return {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: {
      name: `${revision}-deployment`,
      namespace: project,
      labels: {
        [FUNCTION_NAME_LABEL]: name,
        [REVISION_LABEL]: revision,
      },
    },
    spec: { replicas: specReplicas },
    status: { readyReplicas },
  };
}

export function secretFixture(
  name: string,
  data: {
    [key: string]: string;
  },
  project = 'demo',
): K8sResourceKind {
  return configFixture(name, project, data, 'Secret');
}

function configFixture(
  name: string,
  project: string,
  data: {
    [key: string]: string;
  },
  kind: 'Secret' | 'ConfigMap',
): K8sResourceKind {
  return {
    apiVersion: 'v1',
    kind,
    metadata: {
      name,
      namespace: project,
    },
    data,
  };
}

export function configMapFixture(
  name: string,
  data: {
    [key: string]: string;
  },
  project = 'demo',
): K8sResourceKind {
  return configFixture(name, project, data, 'ConfigMap');
}

export const useK8sWatchResourceStub = (config: WatchK8sResource) => {
  if (!config) return [[], true, null];

  const { group, kind } = config.groupVersionKind ?? {};

  if (group === 'serving.knative.dev' && kind === 'Service')
    return [
      filterBySelector(watchFixtures.knSvcs, config),
      watchFixtures.knLoaded,
      watchFixtures.knError,
    ];

  if (group === 'apps' && kind === 'Deployment')
    return [
      filterBySelector(watchFixtures.deps, config),
      watchFixtures.depLoaded,
      watchFixtures.depError,
    ];

  if (!group && kind === 'Secret') {
    return [
      filterByProject(watchFixtures.secrets, config.namespace),
      watchFixtures.secretLoaded,
      watchFixtures.secretError,
    ];
  }

  if (!group && kind === 'ConfigMap')
    return [
      filterByProject(watchFixtures.configMaps, config.namespace),
      watchFixtures.cmLoaded,
      watchFixtures.cmError,
    ];

  return [[], true, null];

  function filterBySelector(items: K8sResourceKind[], config: WatchK8sResource): K8sResourceKind[] {
    const expr = config?.selector?.matchExpressions?.find(
      (e) => e.key === FUNCTION_NAME_LABEL && e.operator === 'In',
    );

    if (!expr) return items;

    const filteredItems = items.filter((item) => {
      const name = item.metadata?.labels?.[FUNCTION_NAME_LABEL];
      return name != null && expr.values?.includes(name);
    });

    return filterByProject(filteredItems, config?.namespace);
  }

  function filterByProject(
    items: K8sResourceKind[],
    project: string | undefined,
  ): K8sResourceKind[] {
    // if a project is provided it's filtering by it
    if (config?.namespace !== undefined)
      return items.filter((item) => item.metadata?.namespace === project);
    return items;
  }
};
// END: useK8sWatchResourceStub ------------------------------------------------

// START: useActiveProjectStub -----------------------------------------------
let projectFixture = 'demo';
const listeners = new Set<() => void>();

// Reactive stub for the SDK's useActiveNamespace hook. Uses
// useSyncExternalStore so that calling setActiveProject in a test
// triggers a React re-render, matching real console behavior.
export const useActiveProjectStub = () => {
  const result = useSyncExternalStore(
    (callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    () => projectFixture,
  );
  return [result, setActiveProject];
};

// Update the active project and notify React. Wrap in act() in tests.
export function setActiveProject(project: string) {
  projectFixture = project;
  listeners.forEach((listener) => listener());
}
// END: useActiveProjectStub -------------------------------------------------

// START: isAllProjectsKeyFake ------------------------------------------------
export const isAllProjectsKeyFake = (project: string) => project === '#ALL_NS#';
// END: isAllProjectsKeyFake --------------------------------------------------

// START: useDeleteModalStub ---------------------------------------------------
export const useDeleteModalStub = (
  _resource: K8sResourceKind,
  _redirectTo?: string,
  _message?: JSX.Element,
  btnText?: ReactNode,
) => {
  return () => {
    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.textContent = String(btnText ?? 'Delete');
    document.body.appendChild(modal);
  };
};
// END: useDeleteModalStub -----------------------------------------------------
