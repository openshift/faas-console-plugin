import { http, HttpResponse } from 'msw';
import { BACKEND_API } from '../testing/constants';
import { server } from '../testing/mswServer';
import {
  CreateFunctionRequest,
  FileEntry,
  FunctionMetadata,
  K8sKeyedResource,
  WorkflowRunRecord,
} from '../types';

// -----------------------------------------------------------------------------
// Test Doubles ----------------------------------------------------------------
// -----------------------------------------------------------------------------

export function listFunctionsStub(
  {
    responses,
    errorResponse,
    wait,
  }: {
    responses?: FunctionMetadata[];
    errorResponse?: { message: string; status: number };
    wait?: Promise<void>;
  } = {
    responses: [],
  },
) {
  server.use(
    http.get(`${BACKEND_API}/api/v1/func/list`, async ({ request }) => {
      if (errorResponse?.message && errorResponse?.status)
        return HttpResponse.json(
          { message: errorResponse?.message },
          { status: errorResponse.status },
        );

      if (wait) await wait;

      const url = new URL(request.url);

      const all = url.searchParams.get('all');
      if (all === 'true') return HttpResponse.json(responses);

      const namespace = url.searchParams.get('namespace');
      if (!namespace)
        return HttpResponse.json({ message: 'namespace can not be empty' }, { status: 400 });

      return HttpResponse.json(responses?.filter((item) => item.namespace === namespace));
    }),
  );
}

export function getFilesStub(
  {
    owner = 'twoGiants',
    repoName = 'my-func',
    responses,
    errorResponse,
    wait,
  }: {
    owner?: string;
    repoName?: string;
    responses?: FileEntry[];
    errorResponse?: { message: string; status: number };
    wait?: Promise<void>;
  } = {
    responses: [],
  },
) {
  server.use(
    http.get(`${BACKEND_API}/api/v1/func/${owner}/${repoName}/files`, async () => {
      if (errorResponse?.message && errorResponse?.status)
        return HttpResponse.json(
          { message: errorResponse?.message },
          { status: errorResponse.status },
        );

      if (wait) await wait;

      return HttpResponse.json(responses);
    }),
  );
}

export function putFilesStub({
  owner = 'twoGiants',
  repoName = 'my-func',
  errorResponse,
  wait,
}: {
  owner?: string;
  repoName?: string;
  errorResponse?: { message: string; status: number };
  wait?: Promise<void>;
} = {}) {
  server.use(
    http.put(`${BACKEND_API}/api/v1/func/${owner}/${repoName}/files`, async () => {
      if (errorResponse?.message && errorResponse?.status)
        return HttpResponse.json(
          { message: errorResponse?.message },
          { status: errorResponse.status },
        );

      if (wait) await wait;

      return new HttpResponse(null, { status: 204 });
    }),
  );
}

export type WorkflowRunStreamEvent =
  | { type: 'workflow-run-status'; runs: WorkflowRunRecord }
  | { type: 'app-error'; message: string; code?: number };

export function receiveWorkflowRunEventsStub({
  snapshot,
  stream,
  errorResponse,
}: {
  snapshot?: WorkflowRunRecord;
  stream?: AsyncIterable<WorkflowRunStreamEvent>;
  errorResponse?: { message: string; status: number };
} = {}) {
  const encoder = new TextEncoder();
  let start: (controller: ReadableStreamDefaultController<Uint8Array<ArrayBufferLike>>) => void;

  if (stream)
    start = async (controller: ReadableStreamDefaultController<Uint8Array<ArrayBufferLike>>) => {
      try {
        for await (const event of stream) {
          const data =
            event.type === 'workflow-run-status'
              ? `event: workflow-run-status\ndata: ${JSON.stringify(event.runs)}\n\n`
              : `event: app-error\ndata: ${JSON.stringify({ message: event.message, code: event.code })}\n\n`;
          controller.enqueue(encoder.encode(data));
        }
        controller.close();
      } catch (e) {
        controller.error(e);
      }
    };
  else if (snapshot)
    start = (controller) => {
      controller.enqueue(
        encoder.encode(`event: workflow-run-status\ndata: ${JSON.stringify(snapshot)}\n\n`),
      );
    };

  server.use(
    http.get(`${BACKEND_API}/api/v1/func/workflow-run/watch`, () => {
      if (errorResponse?.message && errorResponse?.status)
        return HttpResponse.json(
          { message: errorResponse?.message },
          { status: errorResponse.status },
        );

      const body = new ReadableStream<Uint8Array>({ start });
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
    }),
  );
}

export function createFunctionStub({
  errorResponse,
  wait,
}: {
  errorResponse?: { message: string; status: number };
  wait?: Promise<void>;
} = {}): CreateFunctionRequest[] {
  const requests: CreateFunctionRequest[] = [];

  server.use(
    http.post(`${BACKEND_API}/api/v1/func/create`, async ({ request }) => {
      if (errorResponse?.message && errorResponse?.status)
        return HttpResponse.json(
          { message: errorResponse?.message },
          { status: errorResponse.status },
        );

      if (wait) await wait;

      requests.push((await request.json()) as CreateFunctionRequest);
      return new HttpResponse(null, { status: 201 });
    }),
  );

  return requests;
}

export function getProjectsStub({
  projects = [],
  systemProjects = [],
  errorResponse,
  wait,
}: {
  projects?: string[];
  systemProjects?: string[];
  errorResponse?: { message: string; status: number };
  wait?: Promise<void>;
} = {}) {
  server.use(
    http.get(`${BACKEND_API}/api/v1/projects`, async () => {
      if (wait) await wait;

      if (errorResponse?.message && errorResponse?.status)
        return HttpResponse.json(
          { message: errorResponse?.message },
          { status: errorResponse.status },
        );

      return HttpResponse.json({ projects, systemProjects });
    }),
  );
}

interface KeyedResourcesStubOptions {
  byProject?: Record<string, K8sKeyedResource[]>;
  errorResponse?: { message: string; status: number };
  // Holds the answer for a project until the promise settles.
  waitFor?: Partial<Record<string, Promise<void>>>;
}

// Returns the projects requested so far, in order.
function keyedResourcesStub(
  resource: 'secrets' | 'configmaps',
  { byProject = {}, errorResponse, waitFor = {} }: KeyedResourcesStubOptions,
): string[] {
  const requested: string[] = [];

  server.use(
    http.get(`${BACKEND_API}/api/v1/projects/:project/${resource}`, async ({ params }) => {
      const project = params.project as string;
      requested.push(project);
      await waitFor[project];

      if (errorResponse)
        return HttpResponse.json(
          { message: errorResponse.message },
          { status: errorResponse.status },
        );

      return HttpResponse.json(byProject[project] ?? []);
    }),
  );

  return requested;
}

export function getSecretsStub(options: KeyedResourcesStubOptions = {}): string[] {
  return keyedResourcesStub('secrets', options);
}

export function getConfigMapsStub(options: KeyedResourcesStubOptions = {}): string[] {
  return keyedResourcesStub('configmaps', options);
}
