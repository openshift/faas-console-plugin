import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useParams } from 'react-router';
import {
  fetchGithubUserStub,
  noGithubUserStub,
  disconnectGithubUserStub,
  connectGithubUserStub,
} from '../../common/testing/authClientStub';
import {
  deployFunctionStub,
  listFunctionsStub,
  receiveWorkflowRunEventsStub,
  WorkflowRunStreamEvent,
} from '../../common/testing/functionsClientStub';
import { server } from '../../common/testing/mswServer';
import { functionMetadata } from '../../common/testing/testData';
import { timerFake } from '../../common/testing/timerFake';
import { FUNCTION_NAME_LABEL, FunctionMetadata } from '../../common/types';
import { AsyncQueue } from '../../common/testing/AsyncQueue';
import FunctionsListPage from './FunctionsListPage';

// vi.mock is hoisted above imports, so regular imports aren't available in the factory.
// vi.hoisted runs before vi.mock, making the sdkTestDoubles available to the factory.
// https://vitest.dev/api/vi.html#vi-hoisted
const sdkTestDoubles = await vi.hoisted(async () => import('../../common/testing/sdkTestDoubles'));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@openshift-console/dynamic-plugin-sdk', () => ({
  HttpError: sdkTestDoubles.HttpError,
  consoleFetch: sdkTestDoubles.consoleFetchStub,
  consoleFetchJSON: sdkTestDoubles.consoleFetchJSONStub,
  NamespaceBar: () => null,
  DocumentTitle: ({ children }: { children: string }) => children,
  ListPageHeader: ({ title, children }: { title: string; children?: React.ReactNode }) => (
    <>
      {title}
      {children}
    </>
  ),
  SuccessStatus: ({ title }: { title: string }) => <span>Success: {title}</span>,
  ErrorStatus: ({ title }: { title: string }) => <span>Error: {title}</span>,
  InfoStatus: ({ title }: { title: string }) => <span>Info: {title}</span>,
  StatusIconAndText: ({ title }: { title: string }) => <span>Warning: {title}</span>,
  useDeleteModal: sdkTestDoubles.useDeleteModalStub,
  useK8sWatchResource: sdkTestDoubles.useK8sWatchResourceStub,
  useActiveNamespace: sdkTestDoubles.useActiveNamespaceStub,
  isAllNamespacesKey: sdkTestDoubles.isAllNamespaceKeyFake,
}));

describe('FunctionsListPage', () => {
  const funcName = 'my-func';

  beforeEach(() => {
    fetchGithubUserStub();
  });

  afterEach(() => {
    act(() => sdkTestDoubles.reset());
    server.resetHandlers();
  });

  // End to end through the real AuthProvider: a stored credential means the
  // page comes up connected, with no PAT prompt in the user's way.
  it('connects automatically when the backend already holds a credential', async () => {
    listFunctionsStub();

    render(
      <MemoryRouter>
        <FunctionsListPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('twoGiants')).toBeInTheDocument();
    expect(screen.queryByText('Personal Access Token')).not.toBeInTheDocument();
  });

  it('prompts for a PAT when the backend holds nothing', async () => {
    noGithubUserStub();
    listFunctionsStub();

    render(
      <MemoryRouter>
        <FunctionsListPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('Personal Access Token')).toBeInTheDocument();
  });

  describe('Visible page elements and loading states', () => {
    it('renders a spinner while loading', () => {
      listFunctionsStub();
      sdkTestDoubles.setWatchFixtures({ knLoaded: false, depLoaded: false });

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(screen.getByRole('progressbar')).toBeInTheDocument();
    });

    it('renders the empty state when loaded with no functions', async () => {
      listFunctionsStub();

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(
        await screen.findByRole('heading', { name: 'No functions found' }),
      ).toBeInTheDocument();
    });

    it('renders table when functions are loaded', async () => {
      listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
      sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture(funcName));

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText(funcName)).toBeInTheDocument();
    });

    it('shows the signed-in user in the header', async () => {
      listFunctionsStub();

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText('twoGiants')).toBeInTheDocument();
    });

    it('renders the setup guide button in the list description', async () => {
      listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(await screen.findByRole('button', { name: 'View setup guide.' })).toBeInTheDocument();
    });
  });

  it('clears the listed functions when the user disconnects', async () => {
    listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
    sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture(funcName));
    disconnectGithubUserStub();

    render(
      <MemoryRouter>
        <FunctionsListPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText(funcName)).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /twoGiants/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Disconnect' }));

    await waitFor(() => expect(screen.queryByText(funcName)).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Connect to GitHub' })).toBeInTheDocument();
  });

  describe('Auth and general error', () => {
    it('renders empty state when API fails', async () => {
      listFunctionsStub({ errorResponse: { message: 'Requires authentication', status: 401 } });

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(
        await screen.findByRole('heading', { name: 'No functions found' }),
      ).toBeInTheDocument();
    });

    it('does not call backend API when not authenticated', async () => {
      noGithubUserStub();
      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(
        await screen.findByRole('heading', { name: 'No functions found', hidden: true }),
      ).toBeInTheDocument();
    });

    it('disables creating a function while not authenticated', async () => {
      noGithubUserStub();
      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(
        await screen.findByRole('heading', { name: 'No functions found', hidden: true }),
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Create function', hidden: true })).toBeDisabled();
    });

    it('shows error alert when listing functions fails', async () => {
      listFunctionsStub({ errorResponse: { message: 'Failed to list functions', status: 500 } });

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText(/Failed to list functions/)).toBeInTheDocument();
    });

    it('resets functions when user reconnects', async () => {
      listFunctionsStub({ responses: [functionMetadata({ repoName: 'fn-a' })] });
      disconnectGithubUserStub();
      connectGithubUserStub();

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText('fn-a')).toBeInTheDocument();

      listFunctionsStub({ responses: [functionMetadata({ repoName: 'fn-b', name: 'fn-b' })] });

      await userEvent.click(screen.getByRole('button', { name: /twoGiants/ }));
      await userEvent.click(screen.getByRole('menuitem', { name: 'Disconnect' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Connect to GitHub' }));

      // Enter PAT and submit
      await userEvent.setup().type(screen.getByLabelText('Personal Access Token'), 'ghp_new');
      await userEvent.setup().click(screen.getByRole('button', { name: 'Connect' }));

      await waitFor(() => {
        expect(screen.getByText('fn-b')).toBeInTheDocument();
        expect(screen.queryByText('fn-a')).not.toBeInTheDocument();
      });
    });
  });

  describe('Functions table', () => {
    describe('Listing', () => {
      it('shows repo and cluster-only functions together in a union list', async () => {
        listFunctionsStub({
          responses: [
            functionMetadata({ repoName: 'repo-func' }),
            clusterFunctionMetadata('cluster-func'),
          ],
        });
        sdkTestDoubles.setWatchFixtures({
          knSvcs: [
            sdkTestDoubles.ksvcFixture('repo-func', 'True'),
            sdkTestDoubles.ksvcFixture('cluster-func', 'True'),
          ],
          deps: [
            sdkTestDoubles.deploymentFixture('repo-func', 1, 1),
            sdkTestDoubles.deploymentFixture('cluster-func', 1, 1),
          ],
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('repo-func')).toBeInTheDocument();
        expect(screen.getByText('cluster-func')).toBeInTheDocument();
      });

      it('shows cluster-only functions that have no discoverable repo', async () => {
        const funcName = 'cluster-only';
        listFunctionsStub({ responses: [clusterFunctionMetadata(funcName)] });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture(funcName));

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText(funcName)).toBeInTheDocument();
      });

      it('shows dash for URL and Replicas for repo functions which are not deployed yet', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Info: NotDeployed')).toBeInTheDocument();
        const row = screen.getByText(funcName).closest('tr')!;
        expect(row.querySelector('[data-label="URL"]')).toHaveTextContent('—');
        expect(row.querySelector('[data-label="Replicas"]')).toHaveTextContent('—');
      });

      it('enriches function with status, replicas, and routeURL from cluster data', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture(funcName));

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Success: Running')).toBeInTheDocument();
        expect(screen.getByText('1')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'my-func-demo' })).toHaveAttribute(
          'href',
          'https://my-func-demo.apps.example.com',
        );
      });

      // Repo name is 'my-repo' but func.yaml name is 'my-func'. The ksvc is
      // labeled with the func.yaml name. Proves matching uses the function name,
      // not the repo name.
      it('uses func.yaml name instead of repo name for cluster matching', async () => {
        listFunctionsStub({
          responses: [
            functionMetadata({
              repoName: 'my-repo',
              name: funcName,
              namespace: 'demo',
              runtime: 'node',
            }),
          ],
        });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture(funcName));
        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText(funcName)).toBeInTheDocument();
        expect(screen.getByText('Success: Running')).toBeInTheDocument();
      });

      it('shows dash for runtime when runtime is empty', async () => {
        listFunctionsStub({ responses: [clusterFunctionMetadata('cluster-func', 'demo', '')] });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture('cluster-func'));

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('cluster-func')).toBeInTheDocument();
        const row = screen.getByText('cluster-func').closest('tr')!;
        expect(row.querySelector('[data-label="Runtime"]')).toHaveTextContent('—');
      });

      it('hides namespace column in single-namespace view', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture(funcName));

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText(funcName)).toBeInTheDocument();
        expect(screen.queryByText('Namespace')).not.toBeInTheDocument();
      });

      it('shows tooltip on secondary workflow-run-failure indicator', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture(funcName));
        receiveWorkflowRunEventsStub({
          snapshot: {
            [`twoGiants/${funcName}`]: {
              status: 'Failed',
              url: 'https://github.com/twoGiants/my-func/actions/runs/1',
            },
          },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Success: Running')).toBeInTheDocument();
        const indicator = screen.getByRole('link', { name: 'Latest workflow run failed' });
        await userEvent.setup().hover(indicator);
        expect(await screen.findByRole('tooltip')).toHaveTextContent('Latest workflow run failed');
      });
    });

    describe('Actions', () => {
      it('navigates to edit page using repoName, not display name', async () => {
        listFunctionsStub({
          responses: [functionMetadata({ repoName: 'my-repo', name: 'my-display-name' })],
        });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture('my-display-name'));

        const EditPage = () => {
          const { name } = useParams();
          return <div>Editing: {name}</div>;
        };

        render(
          <MemoryRouter>
            <Routes>
              <Route path="/" element={<FunctionsListPage />} />
              <Route path="/faas/edit/:name" element={<EditPage />} />
            </Routes>
          </MemoryRouter>,
        );

        expect(await screen.findByText('my-display-name')).toBeInTheDocument();
        await userEvent.setup().click(screen.getByRole('button', { name: 'Edit' }));
        expect(screen.getByText('Editing: my-repo')).toBeInTheDocument();
      });

      it('edit button is disabled for cluster-only functions', async () => {
        listFunctionsStub({ responses: [clusterFunctionMetadata('cluster-func')] });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture('cluster-func'));

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('cluster-func')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Edit' })).toHaveAttribute(
          'aria-disabled',
          'true',
        );
      });

      it('explains why edit is disabled on hover for cluster-only functions', async () => {
        listFunctionsStub({ responses: [clusterFunctionMetadata('cluster-func')] });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture('cluster-func'));

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('cluster-func')).toBeInTheDocument();
        await userEvent.setup().hover(screen.getByRole('button', { name: 'Edit' }));
        expect(await screen.findByText('No source repository to edit')).toBeInTheDocument();
      });

      it('shows an enabled Deploy button for a function that is not deployed', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({
          snapshot: {
            [`twoGiants/${funcName}`]: { id: 1, status: 'Succeeded', url: 'https://run/1' },
          },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText(funcName)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Deploy' })).not.toHaveAttribute(
          'aria-disabled',
          'true',
        );
        expect(screen.queryByRole('button', { name: 'Undeploy' })).not.toBeInTheDocument();
      });

      it('dispatches the deploy on the default branch and shows the started run at once', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({
          snapshot: {
            [`twoGiants/${funcName}`]: { id: 1, status: 'Succeeded', url: 'https://run/1' },
          },
        });
        const deploys = deployFunctionStub({ repoName: funcName });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText(funcName)).toBeInTheDocument();
        await userEvent.setup().click(screen.getByRole('button', { name: 'Deploy' }));

        expect(await screen.findByLabelText('Workflow run in progress')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Deploy' })).toHaveAttribute(
          'aria-disabled',
          'true',
        );
        expect(deploys).toEqual([{ branch: 'main' }]);
        expect(screen.queryByText(/Failed to deploy/)).not.toBeInTheDocument();
      });

      it('shows an error when the deploy fails', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({
          snapshot: {
            [`twoGiants/${funcName}`]: { id: 1, status: 'Succeeded', url: 'https://run/1' },
          },
        });
        deployFunctionStub({
          repoName: funcName,
          errorResponse: { message: 'failed to trigger deploy workflow', status: 502 },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText(funcName)).toBeInTheDocument();
        await userEvent.setup().click(screen.getByRole('button', { name: 'Deploy' }));

        expect(await screen.findByText('Failed to deploy {{name}}: {{error}}')).toBeInTheDocument();
      });

      it('ignores further clicks while a deploy request is in flight', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({
          snapshot: {
            [`twoGiants/${funcName}`]: { id: 1, status: 'Succeeded', url: 'https://run/1' },
          },
        });
        let release!: () => void;
        const deploys = deployFunctionStub({
          repoName: funcName,
          wait: new Promise<void>((resolve) => (release = resolve)),
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText(funcName)).toBeInTheDocument();
        const user = userEvent.setup();
        await user.click(screen.getByRole('button', { name: 'Deploy' }));
        await user.click(screen.getByRole('button', { name: 'Deploy' }));

        expect(screen.getByRole('button', { name: 'Deploy' })).toHaveAttribute(
          'aria-disabled',
          'true',
        );
        await user.hover(screen.getByRole('button', { name: 'Deploy' }));
        expect(await screen.findByText('Starting the deploy')).toBeInTheDocument();

        act(() => release());
        await waitFor(() => expect(deploys).toHaveLength(1));
        expect(screen.getByRole('button', { name: 'Deploy' })).toHaveAttribute(
          'aria-disabled',
          'true',
        );
      });

      it('disables Deploy until the workflow status of the repository is known', async () => {
        using stream = new AsyncQueue<WorkflowRunStreamEvent>();
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({ stream });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText(funcName)).toBeInTheDocument();
        const deploy = screen.getByRole('button', { name: 'Deploy' });
        expect(deploy).toHaveAttribute('aria-disabled', 'true');
        await userEvent.setup().hover(deploy);
        expect(await screen.findByText('Checking the latest workflow run')).toBeInTheDocument();

        stream.enqueue({
          type: 'workflow-run-status',
          runs: { [`twoGiants/${funcName}`]: { id: 1, status: 'Succeeded', url: 'https://run/1' } },
        });
        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'Deploy' })).not.toHaveAttribute(
            'aria-disabled',
            'true',
          ),
        );
      });

      it('keeps the started run in progress until the watch reports a run at least as new', async () => {
        using stream = new AsyncQueue<WorkflowRunStreamEvent>();
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({ stream });
        deployFunctionStub({ repoName: funcName, run: { runId: 2, url: 'https://run/2' } });
        const finished = { id: 1, status: 'Succeeded' as const, url: 'https://run/1' };
        stream.enqueue({
          type: 'workflow-run-status',
          runs: { [`twoGiants/${funcName}`]: finished },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'Deploy' })).not.toHaveAttribute(
            'aria-disabled',
            'true',
          ),
        );
        await userEvent.setup().click(screen.getByRole('button', { name: 'Deploy' }));
        expect(await screen.findByLabelText('Workflow run in progress')).toBeInTheDocument();

        // A poll that still reports the previous run does not hide the started one.
        stream.enqueue({
          type: 'workflow-run-status',
          runs: { [`twoGiants/${funcName}`]: finished },
        });
        await act(async () => {});
        expect(screen.getByLabelText('Workflow run in progress')).toBeInTheDocument();

        // Once the watch reports the started run, it is the source of truth again.
        stream.enqueue({
          type: 'workflow-run-status',
          runs: { [`twoGiants/${funcName}`]: { id: 2, status: 'Succeeded', url: 'https://run/2' } },
        });
        await waitFor(() =>
          expect(screen.queryByLabelText('Workflow run in progress')).not.toBeInTheDocument(),
        );
        expect(screen.getByRole('button', { name: 'Deploy' })).not.toHaveAttribute(
          'aria-disabled',
          'true',
        );
      });

      it('confirms the started run from a watch that sends no run IDs', async () => {
        using stream = new AsyncQueue<WorkflowRunStreamEvent>();
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({ stream });
        deployFunctionStub({ repoName: funcName, run: { runId: 2, url: 'https://run/2' } });
        const previous = { status: 'Succeeded' as const, url: 'https://run/1' };
        stream.enqueue({
          type: 'workflow-run-status',
          runs: { [`twoGiants/${funcName}`]: previous },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'Deploy' })).not.toHaveAttribute(
            'aria-disabled',
            'true',
          ),
        );
        await userEvent.setup().click(screen.getByRole('button', { name: 'Deploy' }));
        expect(await screen.findByLabelText('Workflow run in progress')).toBeInTheDocument();

        stream.enqueue({
          type: 'workflow-run-status',
          runs: { [`twoGiants/${funcName}`]: previous },
        });
        await act(async () => {});
        expect(screen.getByLabelText('Workflow run in progress')).toBeInTheDocument();

        // The finished dispatched run must clear the spinner, IDs or not.
        stream.enqueue({
          type: 'workflow-run-status',
          runs: { [`twoGiants/${funcName}`]: { status: 'Succeeded', url: 'https://run/2' } },
        });
        await waitFor(() =>
          expect(screen.queryByLabelText('Workflow run in progress')).not.toBeInTheDocument(),
        );
      });

      it('waits for any newer run when GitHub does not report the started run', async () => {
        using stream = new AsyncQueue<WorkflowRunStreamEvent>();
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({ stream });
        deployFunctionStub({ repoName: funcName, run: {} });
        const finished = { id: 1, status: 'Succeeded' as const, url: 'https://run/1' };
        stream.enqueue({
          type: 'workflow-run-status',
          runs: { [`twoGiants/${funcName}`]: finished },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'Deploy' })).not.toHaveAttribute(
            'aria-disabled',
            'true',
          ),
        );
        await userEvent.setup().click(screen.getByRole('button', { name: 'Deploy' }));
        expect(await screen.findByLabelText('Workflow run in progress')).toBeInTheDocument();

        stream.enqueue({
          type: 'workflow-run-status',
          runs: { [`twoGiants/${funcName}`]: finished },
        });
        await act(async () => {});
        expect(screen.getByLabelText('Workflow run in progress')).toBeInTheDocument();

        stream.enqueue({
          type: 'workflow-run-status',
          runs: { [`twoGiants/${funcName}`]: { id: 2, status: 'Failed', url: 'https://run/2' } },
        });
        await waitFor(() =>
          expect(screen.queryByLabelText('Workflow run in progress')).not.toBeInTheDocument(),
        );
      });

      it('hands the status back to the watch on refresh', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({
          snapshot: {
            [`twoGiants/${funcName}`]: { id: 1, status: 'Succeeded', url: 'https://run/1' },
          },
        });
        deployFunctionStub({ repoName: funcName });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        const user = userEvent.setup();
        expect(await screen.findByText(funcName)).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Deploy' }));
        expect(await screen.findByLabelText('Workflow run in progress')).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Refresh' }));
        await waitFor(() =>
          expect(screen.queryByLabelText('Workflow run in progress')).not.toBeInTheDocument(),
        );
      });

      it('disables Deploy and explains why while waiting for the first workflow run', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({
          snapshot: { [`twoGiants/${funcName}`]: { status: 'None' } },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText(funcName)).toBeInTheDocument();
        await waitFor(async () => {
          await userEvent.setup().hover(screen.getByRole('button', { name: 'Deploy' }));
          expect(screen.getByText('Waiting for the first workflow run')).toBeInTheDocument();
        });
        expect(screen.getByRole('button', { name: 'Deploy' })).toHaveAttribute(
          'aria-disabled',
          'true',
        );
      });

      it('disables Deploy with the status cell wording while a workflow run is in progress', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({
          snapshot: { [`twoGiants/${funcName}`]: { status: 'InProgress' } },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByLabelText('Workflow run in progress')).toBeInTheDocument();
        const deploy = screen.getByRole('button', { name: 'Deploy' });
        expect(deploy).toHaveAttribute('aria-disabled', 'true');
        await userEvent.setup().hover(deploy);
        // Same text as the status cell's spinner label.
        expect(await screen.findByText('Workflow run in progress')).toBeInTheDocument();
      });

      it('shows Undeploy for a running function and launches the undeploy modal', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture(funcName));

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Success: Running')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Deploy' })).not.toBeInTheDocument();
        await userEvent.setup().click(screen.getByRole('button', { name: 'Undeploy' }));
        expect(screen.getByRole('dialog')).toHaveTextContent('Undeploy');
      });

      it('shows Undeploy for a function scaled to zero', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures({
          knSvcs: [sdkTestDoubles.ksvcFixture(funcName, 'True')],
          deps: [sdkTestDoubles.deploymentFixture(funcName, 0, 0)],
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Success: ScaledToZero')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Undeploy' })).toBeInTheDocument();
      });

      it('offers Deploy again for a function in error that has a repository', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({
          snapshot: {
            [`twoGiants/${funcName}`]: { id: 1, status: 'Succeeded', url: 'https://run/1' },
          },
        });
        sdkTestDoubles.setWatchFixtures({
          knSvcs: [sdkTestDoubles.ksvcFixture(funcName, 'False')],
          deps: [sdkTestDoubles.deploymentFixture(funcName, 0, 0)],
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Error: Error')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Deploy' })).not.toHaveAttribute(
          'aria-disabled',
          'true',
        );
      });

      it('disables Deploy and explains why while the function is deploying', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures({ knSvcs: [sdkTestDoubles.ksvcFixture(funcName, 'True')] });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Info: Deploying')).toBeInTheDocument();
        const deploy = screen.getByRole('button', { name: 'Deploy' });
        expect(deploy).toHaveAttribute('aria-disabled', 'true');
        await userEvent.setup().hover(deploy);
        expect(await screen.findByText('Function is not ready to deploy yet')).toBeInTheDocument();
      });

      it('disables Deploy and explains why for a function without a source repository', async () => {
        listFunctionsStub({ responses: [clusterFunctionMetadata('cluster-func')] });
        sdkTestDoubles.setWatchFixtures({
          knSvcs: [sdkTestDoubles.ksvcFixture('cluster-func', 'False')],
          deps: [sdkTestDoubles.deploymentFixture('cluster-func', 0, 0)],
        });
        const deploys = deployFunctionStub({ owner: '', repoName: '' });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Error: Error')).toBeInTheDocument();
        const deploy = screen.getByRole('button', { name: 'Deploy' });
        expect(deploy).toHaveAttribute('aria-disabled', 'true');
        const user = userEvent.setup();
        await user.click(deploy);
        await user.hover(deploy);
        expect(await screen.findByText('No source repository to deploy')).toBeInTheDocument();
        expect(deploys).toHaveLength(0);
      });
    });

    describe('Status column', () => {
      it('shows NotDeployed status for repos without cluster deployment', async () => {
        listFunctionsStub({
          responses: [
            functionMetadata({
              repoName: 'orphan-func',
              name: 'orphan-func',
              namespace: 'demo',
              runtime: 'node',
            }),
          ],
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Info: NotDeployed')).toBeInTheDocument();
      });

      it('shows ScaledToZero status and 0 replicas for a deployment with 0 desired and ready replicas', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures({
          knSvcs: [sdkTestDoubles.ksvcFixture(funcName, 'True')],
          deps: [sdkTestDoubles.deploymentFixture(funcName, 0, 0)],
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Success: ScaledToZero')).toBeInTheDocument();
        expect(screen.getByText('0')).toBeInTheDocument();
      });

      it('shows Deploying status when there is a ksvc but no deployment yet', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures({ knSvcs: [sdkTestDoubles.ksvcFixture(funcName, 'True')] });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Info: Deploying')).toBeInTheDocument();
      });

      it('shows Error status with error message tooltip when the ready condition is false', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures({
          knSvcs: [sdkTestDoubles.ksvcFixture(funcName, 'False')],
          deps: [sdkTestDoubles.deploymentFixture(funcName, 0, 0)],
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Error: Error')).toBeInTheDocument();
        await userEvent.setup().hover(screen.getByText('Error: Error'));
        expect(await screen.findByRole('tooltip')).toHaveTextContent(
          'Deployment error. Reason: Unknown.',
        );
      });

      it('shows Deploying when Ready condition is Unknown', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures({
          knSvcs: [sdkTestDoubles.ksvcFixture(funcName, 'Unknown')],
          deps: [sdkTestDoubles.deploymentFixture(funcName, 1, 0)],
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Info: Deploying')).toBeInTheDocument();
      });

      it('shows Deploying when no Ready condition exists', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        const ksvc = sdkTestDoubles.ksvcFixture(funcName, 'True');
        ksvc.status!.conditions[0].type = 'ConfigurationsReady';
        sdkTestDoubles.setWatchFixtures({
          knSvcs: [ksvc],
          deps: [sdkTestDoubles.deploymentFixture(funcName, 1, 1)],
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Info: Deploying')).toBeInTheDocument();
      });

      it('falls back to function name label when no latestReadyRevisionName', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        const fixture = sdkTestDoubles.funcFixture(funcName);
        fixture.knSvcs![0].status!.latestReadyRevisionName = undefined;
        fixture.deps![0].metadata!.labels = { [FUNCTION_NAME_LABEL]: funcName };
        sdkTestDoubles.setWatchFixtures(fixture);

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Success: Running')).toBeInTheDocument();
      });

      it('picks latest revision deployment when multiple revisions exist', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        const ksvc = sdkTestDoubles.ksvcFixture(funcName, 'True');
        ksvc.status!.latestReadyRevisionName = 'my-func-00002';
        sdkTestDoubles.setWatchFixtures({
          knSvcs: [ksvc],
          deps: [
            sdkTestDoubles.deploymentFixture(funcName, 0, 0, 'demo', 'my-func-00001'),
            sdkTestDoubles.deploymentFixture(funcName, 2, 2, 'demo', 'my-func-00002'),
          ],
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Success: Running')).toBeInTheDocument();
        expect(screen.getByText('2')).toBeInTheDocument();
      });

      it('does not match deployments from a different namespace', async () => {
        sdkTestDoubles.setActiveNamespace('#ALL_NS#');
        listFunctionsStub({
          responses: [
            functionMetadata({ repoName: 'shared-func', name: 'shared-func', namespace: 'ns-a' }),
            functionMetadata({ repoName: 'shared-func', name: 'shared-func', namespace: 'ns-b' }),
          ],
        });
        const sharedRevision = 'shared-func-00001';
        const ksvcA = sdkTestDoubles.ksvcFixture('shared-func', 'True', 'ns-a');
        ksvcA.status!.latestReadyRevisionName = sharedRevision;
        const ksvcB = sdkTestDoubles.ksvcFixture('shared-func', 'True', 'ns-b');
        ksvcB.status!.latestReadyRevisionName = sharedRevision;
        const depB = sdkTestDoubles.deploymentFixture('shared-func', 1, 1, 'ns-b', sharedRevision);
        sdkTestDoubles.setWatchFixtures({ knSvcs: [ksvcA, ksvcB], deps: [depB] });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findAllByText('shared-func')).toHaveLength(2);
        const rows = screen.getAllByText('shared-func').map((el) => el.closest('tr')!);
        const rowA = rows.find((r) => r.textContent?.includes('ns-a'))!;
        const rowB = rows.find((r) => r.textContent?.includes('ns-b'))!;
        expect(rowA).toHaveTextContent('Info: Deploying');
        expect(rowB).toHaveTextContent('Success: Running');
      });

      it('creates a cluster-only entry for a ksvc without a metadata entry', async () => {
        sdkTestDoubles.setActiveNamespace('#ALL_NS#');
        listFunctionsStub({
          responses: [functionMetadata({ repoName: 'hello', name: 'hello', namespace: 'dev' })],
        });
        // The watch returns a ksvc in prod that shares the same function name
        // but has no metadata entry (e.g. deployed via CLI while the page was open).
        sdkTestDoubles.setWatchFixtures({
          knSvcs: [
            sdkTestDoubles.ksvcFixture('hello', 'True', 'dev'),
            sdkTestDoubles.ksvcFixture('hello', 'True', 'prod'),
          ],
          deps: [
            sdkTestDoubles.deploymentFixture('hello', 1, 1, 'dev'),
            sdkTestDoubles.deploymentFixture('hello', 1, 1, 'prod'),
          ],
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        // Both functions render: dev from metadata, prod as a cluster-only entry
        expect(await screen.findAllByText('hello')).toHaveLength(2);
        expect(screen.getAllByText('Success: Running')).toHaveLength(2);
      });

      it('cluster-only functions are not enriched with workflow data', async () => {
        // Cluster-only functions have no GitHub repo, so there is no workflow
        // to watch. The SSE stream keys by owner/repoName, which a cluster-only
        // function doesn't have. Workflow enrichment skips these entries.
        listFunctionsStub({
          responses: [{ name: 'cluster-func', namespace: 'demo', source: 'cluster' as const }],
        });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture('cluster-func'));
        receiveWorkflowRunEventsStub({
          snapshot: { 'someone/some-repo': { status: 'InProgress' } },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Success: Running')).toBeInTheDocument();
        expect(screen.queryByLabelText('Workflow run in progress')).not.toBeInTheDocument();
      });

      it('shows empty route URL when ksvc has no status url', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        const ksvc = sdkTestDoubles.ksvcFixture(funcName, 'True');
        ksvc.status = {};
        sdkTestDoubles.setWatchFixtures({ knSvcs: [ksvc] });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText(funcName)).toBeInTheDocument();
        const row = screen.getByText(funcName).closest('tr')!;
        expect(row.querySelector('[data-label="URL"]')).toHaveTextContent('—');
      });

      it('shows Undeploying when ksvc has a deletionTimestamp', async () => {
        const ksvc = sdkTestDoubles.ksvcFixture(funcName, 'True');
        ksvc.metadata!.deletionTimestamp = '2026-10-10T12:00:00Z';
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures({
          knSvcs: [ksvc],
          deps: [sdkTestDoubles.deploymentFixture(funcName, 1, 1)],
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Info: Undeploying')).toBeInTheDocument();
      });

      it('surfaces K8s watch errors', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures({
          knError: new Error('ksvc watch failed'),
          depError: new Error('dep watch failed'),
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText(/ksvc watch failed/)).toBeInTheDocument();
        expect(screen.getByText(/dep watch failed/)).toBeInTheDocument();
      });

      it('shows NotDeployed with build-in-progress indicator when the function is building', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({
          snapshot: { [`twoGiants/${funcName}`]: { status: 'InProgress' } },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Info: NotDeployed')).toBeInTheDocument();
        expect(screen.getByLabelText('Workflow run in progress')).toBeInTheDocument();
      });

      it('keeps Running with a build-in-progress indicator when the cluster is Running', async () => {
        // Non-destructive: a serving function keeps its green Running status while a
        // new revision builds; the build is surfaced only as a secondary spinner.
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture(funcName));
        receiveWorkflowRunEventsStub({
          snapshot: { [`twoGiants/${funcName}`]: { status: 'InProgress' } },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Success: Running')).toBeInTheDocument();
        expect(screen.getByLabelText('Workflow run in progress')).toBeInTheDocument();
      });

      it('keeps Running with a build-failed indicator when the cluster is Running', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture(funcName));
        receiveWorkflowRunEventsStub({
          snapshot: {
            [`twoGiants/${funcName}`]: {
              status: 'Failed',
              url: 'https://github.com/twoGiants/my-func/actions/runs/1',
            },
          },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Success: Running')).toBeInTheDocument();
        expect(screen.queryByText('Error: BuildFailed')).not.toBeInTheDocument();
        // The failed rebuild is surfaced as a secondary indicator linking to the run.
        expect(
          await screen.findByRole('link', { name: 'Latest workflow run failed' }),
        ).toHaveAttribute('href', 'https://github.com/twoGiants/my-func/actions/runs/1');
      });

      it('keeps ScaledToZero with a workflow-run-in-progress indicator when the cluster is scaled to zero', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures({
          knSvcs: [sdkTestDoubles.ksvcFixture(funcName, 'True')],
          deps: [sdkTestDoubles.deploymentFixture(funcName, 0, 0)],
        });
        receiveWorkflowRunEventsStub({
          snapshot: { [`twoGiants/${funcName}`]: { status: 'InProgress' } },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Success: ScaledToZero')).toBeInTheDocument();
        expect(screen.getByLabelText('Workflow run in progress')).toBeInTheDocument();
      });

      it('keeps ScaledToZero with a build-failed indicator when the cluster is scaled to zero', async () => {
        // A scaled-to-zero function is deployed and available (idle, cold-starts on
        // demand), so a failed rebuild must not overwrite it with BuildFailed.
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures({
          knSvcs: [sdkTestDoubles.ksvcFixture(funcName, 'True')],
          deps: [sdkTestDoubles.deploymentFixture(funcName, 0, 0)],
        });
        receiveWorkflowRunEventsStub({
          snapshot: {
            [`twoGiants/${funcName}`]: {
              status: 'Failed',
              url: 'https://github.com/twoGiants/my-func/actions/runs/1',
            },
          },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Success: ScaledToZero')).toBeInTheDocument();
        expect(screen.queryByText('Error: BuildFailed')).not.toBeInTheDocument();
        expect(
          await screen.findByRole('link', { name: 'Latest workflow run failed' }),
        ).toHaveAttribute('href', 'https://github.com/twoGiants/my-func/actions/runs/1');
      });

      it('keeps Deploying with a build-in-progress indicator while a new revision rolls out', async () => {
        // A live function reports Deploying for a moment when the build applies a new
        // revision. Overwriting that with Building flickered the row through a status
        // it had already passed on every redeploy.
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures({ knSvcs: [sdkTestDoubles.ksvcFixture(funcName, 'True')] });
        receiveWorkflowRunEventsStub({
          snapshot: { [`twoGiants/${funcName}`]: { status: 'InProgress' } },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Info: Deploying')).toBeInTheDocument();
        expect(screen.getByLabelText('Workflow run in progress')).toBeInTheDocument();
      });

      it('keeps a cluster Error with a build-failed indicator when the Latest workflow run failed', async () => {
        // Ready=False means a deployed revision is broken, which matters more than
        // the failed rebuild, so the build drops to a secondary indicator.
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures({
          knSvcs: [sdkTestDoubles.ksvcFixture(funcName, 'False')],
          deps: [sdkTestDoubles.deploymentFixture(funcName, 1, 0)],
        });
        receiveWorkflowRunEventsStub({
          snapshot: {
            [`twoGiants/${funcName}`]: {
              status: 'Failed',
              url: 'https://github.com/twoGiants/my-func/actions/runs/1',
            },
          },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Error: Error')).toBeInTheDocument();
        expect(screen.queryByText('Error: BuildFailed')).not.toBeInTheDocument();
        expect(
          await screen.findByRole('link', { name: 'Latest workflow run failed' }),
        ).toHaveAttribute('href', 'https://github.com/twoGiants/my-func/actions/runs/1');
      });

      it('shows Error primary with build-failed secondary for a repo-level error with a failed build', async () => {
        sdkTestDoubles.setActiveNamespace('#ALL_NS#');
        listFunctionsStub({
          responses: [
            {
              owner: 'twoGiants',
              repoName: funcName,
              repoURL: '',
              defaultBranch: 'main',
              source: 'repo' as const,
              error: 'cannot read func.yaml',
            },
          ],
        });
        receiveWorkflowRunEventsStub({
          snapshot: {
            [`twoGiants/${funcName}`]: {
              status: 'Failed',
              url: 'https://github.com/twoGiants/my-func/actions/runs/1',
            },
          },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        // Repo error is primary
        expect(await screen.findByText('Error: Error')).toBeInTheDocument();
        // Build failure is secondary indicator
        expect(screen.getByRole('link', { name: 'Latest workflow run failed' })).toHaveAttribute(
          'href',
          'https://github.com/twoGiants/my-func/actions/runs/1',
        );
        // Name falls back to repoName
        expect(screen.getByText(funcName)).toBeInTheDocument();
      });

      it('shows Error and falls back to repo name for broken func.yaml', async () => {
        sdkTestDoubles.setActiveNamespace('#ALL_NS#');
        listFunctionsStub({
          responses: [
            {
              owner: 'twoGiants',
              repoName: 'broken-repo',
              repoURL: '',
              defaultBranch: 'main',
              source: 'repo' as const,
              error: 'invalid func.yaml',
            },
          ],
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('broken-repo')).toBeInTheDocument();
        expect(screen.getByText('Error: Error')).toBeInTheDocument();
      });

      it('renders both rows when a broken repo owner matches a healthy function namespace', async () => {
        sdkTestDoubles.setActiveNamespace('#ALL_NS#');
        listFunctionsStub({
          responses: [
            functionMetadata({ repoName: 'my-func', name: 'my-func', namespace: 'alice' }),
            {
              owner: 'alice',
              repoName: 'my-func',
              repoURL: '',
              defaultBranch: 'main',
              source: 'repo' as const,
              error: 'invalid func.yaml',
            },
          ],
        });
        sdkTestDoubles.setWatchFixtures({
          knSvcs: [sdkTestDoubles.ksvcFixture('my-func', 'True', 'alice')],
          deps: [sdkTestDoubles.deploymentFixture('my-func', 1, 1, 'alice')],
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        // Both rows render: the healthy function shows Running, the broken one shows Error.
        // Without the ~ key prefix, the broken entry would overwrite the healthy one.
        expect(await screen.findByText('Success: Running')).toBeInTheDocument();
        expect(screen.getByText('Error: Error')).toBeInTheDocument();
        expect(screen.getAllByText('my-func')).toHaveLength(2);
      });

      it('renders a single row when a repo error leaves the func.yaml name intact', async () => {
        // The backend reports a namespace error (SRVOCF-1092) on a function
        // whose func.yaml parsed fine, so the entry keeps its name and still
        // has to match its cluster counterpart instead of duplicating it.
        listFunctionsStub({
          responses: [
            functionMetadata({ repoName: 'my-repo', name: funcName, error: 'namespace not found' }),
          ],
        });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture(funcName));

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        // Repo error stays primary, cluster status is not shown alongside it
        expect(await screen.findByText('Error: Error')).toBeInTheDocument();
        expect(screen.queryByText('Success: Running')).not.toBeInTheDocument();
        expect(screen.getAllByText(funcName)).toHaveLength(1);

        await userEvent.setup().hover(screen.getByText('Error: Error'));
        expect(await screen.findByRole('tooltip')).toHaveTextContent('namespace not found');
      });

      it('shows Error with tooltip containing the error message', async () => {
        sdkTestDoubles.setActiveNamespace('#ALL_NS#');
        listFunctionsStub({
          responses: [
            {
              owner: 'twoGiants',
              repoName: 'broken-repo',
              repoURL: '',
              defaultBranch: 'main',
              source: 'repo' as const,
              error: 'invalid func.yaml',
            },
          ],
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Error: Error')).toBeInTheDocument();
        await userEvent.setup().hover(screen.getByText('Error: Error'));
        expect(await screen.findByRole('tooltip')).toHaveTextContent('invalid func.yaml');
      });

      it('shows Error primary with build-in-progress secondary for broken func.yaml with active build', async () => {
        sdkTestDoubles.setActiveNamespace('#ALL_NS#');
        listFunctionsStub({
          responses: [
            {
              owner: 'twoGiants',
              repoName: 'broken-repo',
              repoURL: '',
              defaultBranch: 'main',
              source: 'repo' as const,
              error: 'invalid func.yaml',
            },
          ],
        });
        receiveWorkflowRunEventsStub({
          snapshot: { 'twoGiants/broken-repo': { status: 'InProgress' } },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Error: Error')).toBeInTheDocument();
        expect(screen.getByLabelText('Workflow run in progress')).toBeInTheDocument();
      });

      it('shows NotDeployed with a build-failed indicator linking to the run', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({
          snapshot: {
            [`twoGiants/${funcName}`]: {
              status: 'Failed',
              url: 'https://github.com/twoGiants/my-func/actions/runs/1',
            },
          },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Info: NotDeployed')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Latest workflow run failed' })).toHaveAttribute(
          'href',
          'https://github.com/twoGiants/my-func/actions/runs/1',
        );
      });

      it('shows an error alert when the workflow run stream fails', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: 'my-repo' })] });
        receiveWorkflowRunEventsStub({
          errorResponse: { message: 'Service Unavailable', status: 503 },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        await waitFor(() => {
          expect(screen.getByText('Error')).toBeInTheDocument();
          expect(screen.getByText('Server error (503)')).toBeInTheDocument();
        });
      });

      it('clears the stream error alert when the stream recovers', async () => {
        using timer = timerFake();
        listFunctionsStub({ responses: [functionMetadata({ repoName: 'my-repo' })] });
        // Initial endpoint response is an error
        receiveWorkflowRunEventsStub({
          errorResponse: { message: 'Service Unavailable', status: 503 },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        // Verify error alert is displayed
        await waitFor(() => {
          expect(screen.getByText('Error')).toBeInTheDocument();
          expect(screen.getByText('Server error (503)')).toBeInTheDocument();
        });

        // Update MSW to return successful stream (reconnection will retry after 3000ms)
        receiveWorkflowRunEventsStub({
          snapshot: { 'twoGiants/my-repo': { status: 'Succeeded' } },
        });

        // Advance past reconnect delay (3000ms)
        await act(() => timer.advance(3500));

        // Error should clear after reconnection
        await waitFor(
          () => {
            expect(screen.queryByText('Server error (503)')).not.toBeInTheDocument();
          },
          { timeout: 500 },
        );
      });

      it('transitions NotDeployed -> Building -> Succeeded back to NotDeployed', async () => {
        using stream = new AsyncQueue<WorkflowRunStreamEvent>();
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({ stream });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        // Initial state: NotDeployed with no build activity
        expect(await screen.findByText('Info: NotDeployed')).toBeInTheDocument();
        expect(screen.queryByLabelText('Workflow run in progress')).not.toBeInTheDocument();

        // Emit Building status
        stream.enqueue({
          type: 'workflow-run-status',
          runs: { [`twoGiants/${funcName}`]: { status: 'InProgress' } },
        });

        // NotDeployed stays primary, spinner appears as secondary
        await waitFor(() => {
          expect(screen.getByText('Info: NotDeployed')).toBeInTheDocument();
          expect(screen.getByLabelText('Workflow run in progress')).toBeInTheDocument();
        });

        // Emit Succeeded status
        stream.enqueue({
          type: 'workflow-run-status',
          runs: { [`twoGiants/${funcName}`]: { status: 'Succeeded' } },
        });

        // Succeeded: spinner gone, still NotDeployed. Deploying comes from
        // the K8s watch when the ksvc appears.
        await waitFor(() => {
          expect(screen.queryByLabelText('Workflow run in progress')).not.toBeInTheDocument();
          expect(screen.getByText('Info: NotDeployed')).toBeInTheDocument();
        });
      });

      it('updates multiple functions with different status transitions', async () => {
        using stream = new AsyncQueue<WorkflowRunStreamEvent>();
        const func1 = 'func-alpha';
        const func2 = 'func-beta';
        listFunctionsStub({
          responses: [
            functionMetadata({ repoName: 'repo-alpha', name: func1 }),
            functionMetadata({ repoName: 'repo-beta', name: func2 }),
          ],
        });
        receiveWorkflowRunEventsStub({ stream });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        // Both functions render initially
        expect(await screen.findByText(func1)).toBeInTheDocument();
        expect(screen.getByText(func2)).toBeInTheDocument();

        // Snapshot: func-alpha Building
        stream.enqueue({
          type: 'workflow-run-status',
          runs: { [`twoGiants/repo-alpha`]: { status: 'InProgress' } },
        });
        await waitFor(() => {
          const row1 = screen.getByText(func1).closest('tr');
          const row2 = screen.getByText(func2).closest('tr');
          expect(
            row1?.querySelector('[aria-label="Workflow run in progress"]'),
          ).toBeInTheDocument();
          expect(
            row2?.querySelector('[aria-label="Workflow run in progress"]'),
          ).not.toBeInTheDocument();
        });

        // Snapshot: func-alpha Succeeded, func-beta Building
        stream.enqueue({
          type: 'workflow-run-status',
          runs: {
            [`twoGiants/repo-alpha`]: { status: 'Succeeded' },
            [`twoGiants/repo-beta`]: { status: 'InProgress' },
          },
        });
        await waitFor(() => {
          const row1 = screen.getByText(func1).closest('tr');
          const row2 = screen.getByText(func2).closest('tr');
          expect(
            row1?.querySelector('[aria-label="Workflow run in progress"]'),
          ).not.toBeInTheDocument();
          expect(
            row2?.querySelector('[aria-label="Workflow run in progress"]'),
          ).toBeInTheDocument();
        });

        // Snapshot: both Succeeded
        stream.enqueue({
          type: 'workflow-run-status',
          runs: {
            [`twoGiants/repo-alpha`]: { status: 'Succeeded' },
            [`twoGiants/repo-beta`]: { status: 'Succeeded' },
          },
        });
        await waitFor(() => {
          const row1 = screen.getByText(func1).closest('tr');
          const row2 = screen.getByText(func2).closest('tr');
          expect(
            row1?.querySelector('[aria-label="Workflow run in progress"]'),
          ).not.toBeInTheDocument();
          expect(
            row2?.querySelector('[aria-label="Workflow run in progress"]'),
          ).not.toBeInTheDocument();
        });
      });

      it('preserves functions while workflow error is present', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture(funcName));
        receiveWorkflowRunEventsStub({
          errorResponse: { message: 'Service Unavailable', status: 503 },
        });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText('Success: Running')).toBeInTheDocument();
        expect(screen.getByText(/Server error/)).toBeInTheDocument();
      });

      it('preserves workflow status across stream reconnect (no flicker)', async () => {
        using stream = new AsyncQueue<WorkflowRunStreamEvent>();
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        receiveWorkflowRunEventsStub({ stream });

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText(funcName)).toBeInTheDocument();

        stream.enqueue({
          type: 'workflow-run-status',
          runs: { [`twoGiants/${funcName}`]: { status: 'InProgress' } },
        });
        await waitFor(() => {
          expect(screen.getByLabelText('Workflow run in progress')).toBeInTheDocument();
        });

        // Auth error closes the stream
        stream.enqueue({ type: 'app-error', message: 'auth expired', code: 401 });
        await waitFor(() => expect(screen.getByText(/Authentication expired/)).toBeInTheDocument());

        // Building indicator should still be visible (not cleared on error)
        expect(screen.getByLabelText('Workflow run in progress')).toBeInTheDocument();
      });

      it('shows the undeploy button as enabled when ksvc exists', async () => {
        listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });
        sdkTestDoubles.setWatchFixtures(sdkTestDoubles.funcFixture(funcName));

        render(
          <MemoryRouter>
            <FunctionsListPage />
          </MemoryRouter>,
        );

        expect(await screen.findByText(funcName)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Undeploy' })).toBeEnabled();
      });
    });
  });

  describe('Refresh button behaviour', () => {
    it('re-fetch updates list after refresh if a repo was deleted', async () => {
      const salesFuncRepoItem = functionMetadata({
        repoName: 'sales-aggregator',
        name: 'sales-aggregator',
        namespace: 'demo',
        runtime: 'go',
      });
      const transcribeFuncRepoItem = functionMetadata({
        repoName: 'transcriber',
        name: 'transcriber',
        namespace: 'demo',
        runtime: 'go',
      });

      listFunctionsStub({
        responses: [salesFuncRepoItem, transcribeFuncRepoItem],
      });

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText(salesFuncRepoItem.name!)).toBeInTheDocument();
      expect(screen.getByText(transcribeFuncRepoItem.name!)).toBeInTheDocument();

      // simulate transcribe func repo deletion
      listFunctionsStub({
        responses: [salesFuncRepoItem],
      });

      await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));

      await waitFor(() => {
        expect(screen.getByText(salesFuncRepoItem.name!)).toBeInTheDocument();
        expect(screen.queryByText(transcribeFuncRepoItem.name!)).not.toBeInTheDocument();
      });
    });

    it('does not show spinner on refresh button during initial page load', async () => {
      listFunctionsStub({ responses: [functionMetadata({ repoName: funcName })] });

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText(funcName)).toBeInTheDocument();
      const refreshBtn = screen.getByRole('button', { name: 'Refresh' });
      expect(refreshBtn.querySelector('[role="progressbar"]')).not.toBeInTheDocument();
    });

    it('shows spinner on refresh button only while a button-triggered refresh is in flight', async () => {
      listFunctionsStub({
        responses: [functionMetadata({ repoName: 'fn-a' })],
      });

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText('fn-a')).toBeInTheDocument();

      // add an infinite delay in form of a promise which we resolve later to
      // verify that the spinner is gone
      let continueWithRequest = () => {};
      listFunctionsStub({
        responses: [functionMetadata({ repoName: 'fn-a' })],
        wait: new Promise<void>((r) => {
          continueWithRequest = r;
        }),
      });

      await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      await waitFor(() => {
        const btn = screen.getByRole('button', { name: 'Refresh' });
        expect(btn.querySelector('[role="progressbar"]')).toBeInTheDocument();
      });

      continueWithRequest();
      await waitFor(() => {
        const btn = screen.getByRole('button', { name: 'Refresh' });
        expect(btn.querySelector('[role="progressbar"]')).not.toBeInTheDocument();
      });
    });

    it('keeps the table visible during refresh instead of showing the page spinner', async () => {
      listFunctionsStub({ responses: [functionMetadata({ repoName: 'fn-a' })] });

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText('fn-a')).toBeInTheDocument();

      let continueWithRequest = () => {};
      listFunctionsStub({
        responses: [functionMetadata({ repoName: 'fn-a' })],
        wait: new Promise<void>((r) => {
          continueWithRequest = r;
        }),
      });

      await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));

      await waitFor(() => {
        // Table row stays visible during refresh
        expect(screen.getByText('fn-a')).toBeInTheDocument();
        // Page spinner does not appear
        expect(screen.queryByRole('progressbar', { name: 'Loading' })).not.toBeInTheDocument();
      });

      continueWithRequest();
    });

    it('shows the button spinner on a second refresh after the first one completed', async () => {
      listFunctionsStub({ responses: [functionMetadata({ repoName: 'fn-a' })] });

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText('fn-a')).toBeInTheDocument();

      // First refresh: completes immediately
      listFunctionsStub({ responses: [functionMetadata({ repoName: 'fn-a' })] });
      await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      await waitFor(() => {
        const btn = screen.getByRole('button', { name: 'Refresh' });
        expect(btn.querySelector('[role="progressbar"]')).not.toBeInTheDocument();
      });

      // Second refresh: blocked
      let continueWithRequest = () => {};
      listFunctionsStub({
        responses: [functionMetadata({ repoName: 'fn-a' })],
        wait: new Promise<void>((r) => {
          continueWithRequest = r;
        }),
      });

      await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      await waitFor(() => {
        const btn = screen.getByRole('button', { name: 'Refresh' });
        expect(btn.querySelector('[role="progressbar"]')).toBeInTheDocument();
      });

      continueWithRequest();
      await waitFor(() => {
        const btn = screen.getByRole('button', { name: 'Refresh' });
        expect(btn.querySelector('[role="progressbar"]')).not.toBeInTheDocument();
      });
    });
  });

  describe('Namespace scoping', () => {
    const devNamespace = 'dev';
    const prodNamespace = 'prod';
    const salesFuncName = 'sales-aggregator';
    const transcriberFuncName = 'transcriber';

    beforeEach(() => {
      const func1Ksvc = sdkTestDoubles.ksvcFixture(salesFuncName, 'True', devNamespace);
      const func1Depl = sdkTestDoubles.deploymentFixture(salesFuncName, 1, 1, devNamespace);

      const func2Ksvc = sdkTestDoubles.ksvcFixture(transcriberFuncName, 'True', prodNamespace);
      const func2Depl = sdkTestDoubles.deploymentFixture(transcriberFuncName, 2, 2, prodNamespace);

      sdkTestDoubles.setWatchFixtures({
        knSvcs: [func1Ksvc, func2Ksvc],
        deps: [func1Depl, func2Depl],
      });

      listFunctionsStub({
        responses: [
          clusterFunctionMetadata(salesFuncName, devNamespace),
          clusterFunctionMetadata(transcriberFuncName, prodNamespace),
        ],
      });
    });

    it('shows function from active "dev" namespace and ignores function from "prod" namespace', async () => {
      sdkTestDoubles.setActiveNamespace(devNamespace);

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText(salesFuncName)).toBeInTheDocument();
      expect(screen.getByText(1)).toBeInTheDocument();

      expect(screen.queryByText(devNamespace)).not.toBeInTheDocument();
      expect(screen.queryByText(transcriberFuncName)).not.toBeInTheDocument();
      expect(screen.queryByText(prodNamespace)).not.toBeInTheDocument();

      expect(screen.getAllByText('Success: Running')).toHaveLength(1);
    });

    it('shows cluster functions from all namespaces when all namespaces are active', async () => {
      sdkTestDoubles.setActiveNamespace('#ALL_NS#');

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText(salesFuncName)).toBeInTheDocument();
      expect(screen.getByText(devNamespace)).toBeInTheDocument();
      expect(screen.getByText(1)).toBeInTheDocument();

      expect(screen.queryByText(transcriberFuncName)).toBeInTheDocument();
      expect(screen.queryByText(prodNamespace)).toBeInTheDocument();
      expect(screen.getByText(2)).toBeInTheDocument();

      expect(screen.getAllByText('Success: Running')).toHaveLength(2);
    });

    it('missing namespace shows an error', async () => {
      sdkTestDoubles.setActiveNamespace('');

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText(/namespace can not be empty/)).toBeInTheDocument();
      expect(screen.queryByText(salesFuncName)).not.toBeInTheDocument();
      expect(screen.queryByText(transcriberFuncName)).not.toBeInTheDocument();
    });

    it('shows spinner during load after namespace switch, hiding stale rows', async () => {
      sdkTestDoubles.setActiveNamespace(devNamespace);

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText(salesFuncName)).toBeInTheDocument();

      let continueWithRequest = () => {};
      listFunctionsStub({
        responses: [clusterFunctionMetadata(transcriberFuncName, prodNamespace)],
        wait: new Promise<void>((r) => {
          continueWithRequest = r;
        }),
      });

      act(() => sdkTestDoubles.setActiveNamespace(prodNamespace));

      expect(screen.getByRole('progressbar')).toBeInTheDocument();
      expect(screen.queryByText(salesFuncName)).not.toBeInTheDocument();

      continueWithRequest();
      expect(await screen.findByText(transcriberFuncName)).toBeInTheDocument();
    });

    it('re-fetches function when namespace changes from "dev" to "prod"', async () => {
      sdkTestDoubles.setActiveNamespace(devNamespace);

      render(
        <MemoryRouter>
          <FunctionsListPage />
        </MemoryRouter>,
      );

      expect(await screen.findByText(salesFuncName)).toBeInTheDocument();
      expect(screen.getByText(1)).toBeInTheDocument();
      expect(screen.queryByText(devNamespace)).not.toBeInTheDocument();
      expect(screen.queryByText(transcriberFuncName)).not.toBeInTheDocument();
      expect(screen.queryByText(prodNamespace)).not.toBeInTheDocument();
      expect(screen.getAllByText('Success: Running')).toHaveLength(1);

      // triggers re-render + re-fetch
      act(() => sdkTestDoubles.setActiveNamespace(prodNamespace));

      expect(await screen.findByText(transcriberFuncName)).toBeInTheDocument();
      expect(screen.getByText(2)).toBeInTheDocument();
      expect(screen.queryByText(prodNamespace)).not.toBeInTheDocument();
      expect(screen.queryByText(salesFuncName)).not.toBeInTheDocument();
      expect(screen.queryByText(devNamespace)).not.toBeInTheDocument();
      expect(screen.getAllByText('Success: Running')).toHaveLength(1);
    });
  });
});

// -----------------------------------------------------------------------------
// Testing framework -----------------------------------------------------------
// -----------------------------------------------------------------------------

// Test data factories ---------------------------------------------------------
function clusterFunctionMetadata(
  name: string,
  namespace = 'demo',
  runtime = 'node',
): FunctionMetadata {
  return {
    owner: '',
    repoName: '',
    repoURL: '',
    defaultBranch: 'main',
    name,
    namespace,
    runtime,
    source: 'cluster',
  };
}
