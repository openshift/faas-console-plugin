import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { fetchGithubUserStub, noGithubUserStub } from '../../common/testing/authClientStub';
import {
  createFunctionStub,
  getConfigMapsStub,
  getProjectsStub,
  getSecretsStub,
} from '../../common/testing/functionsClientStub';
import FunctionCreatePage from './FunctionCreatePage';

// vi.mock is hoisted above imports, so regular imports aren't available in the factory.
// vi.hoisted runs before vi.mock, making the sdkTestDoubles available to the factory.
// https://vitest.dev/api/vi.html#vi-hoisted
const sdkTestDoubles = await vi.hoisted(async () => import('../../common/testing/sdkTestDoubles'));

const mockNavigate = vi.hoisted(() => vi.fn());

const REGISTRY = 'image-registry.openshift-image-registry.svc:5000/';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@openshift-console/dynamic-plugin-sdk', () => ({
  HttpError: sdkTestDoubles.HttpError,
  consoleFetch: sdkTestDoubles.consoleFetchStub,
  consoleFetchJSON: sdkTestDoubles.consoleFetchJSONStub,
  DocumentTitle: ({ children }: { children: string }) => children,
  ListPageHeader: ({ title, children }: { title: string; children?: React.ReactNode }) => (
    <>
      {title}
      {children}
    </>
  ),
  useActiveNamespace: sdkTestDoubles.useActiveNamespaceStub,
}));

vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router')>()),
  useNavigate: () => mockNavigate,
}));

vi.mock('../../common/components/UserAvatar', () => ({
  UserAvatar: () => <span data-testid="user-avatar" />,
}));

describe('FunctionCreatePage', () => {
  beforeEach(() => {
    fetchGithubUserStub();
    // Most flows pick from several projects. The other cases arrange their own fixtures.
    withProjects('default', 'my-functions');
  });

  afterEach(() => {
    vi.clearAllMocks();
    act(() => sdkTestDoubles.reset());
  });

  it('renders CreateFunctionForm for a user the backend already connected', async () => {
    await renderPage();

    expect(await screen.findByRole('textbox', { name: /Owner/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Create/ })).toBeInTheDocument();
  });

  it('creates function via backend, then navigates on submit', async () => {
    const user = userEvent.setup();
    createFunctionStub();

    await renderPage();

    await fillForm(user);
    await user.click(screen.getByRole('button', { name: /Create/ }));

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('/faas');
    });
  });

  it('shows an alert on error', async () => {
    const user = userEvent.setup();
    createFunctionStub({ errorResponse: { message: 'Backend error', status: 500 } });

    await renderPage();

    await fillForm(user);
    await user.click(screen.getByRole('button', { name: /Create/ }));

    expect(await screen.findByText(/Backend error/)).toBeInTheDocument();
  });

  it('sends environment variables to the backend', async () => {
    const user = userEvent.setup();
    const requests = createFunctionStub();

    await renderPage();

    await fillForm(user);
    await user.click(screen.getByRole('button', { name: /Add environment variable/ }));

    const envSection = screen.getByRole('group', { name: /Environment Variables/ });
    await user.type(within(envSection).getAllByRole('textbox', { name: /^Name$/ })[0], 'MY_VAR');
    await user.type(within(envSection).getByRole('textbox', { name: /^Value$/ }), 'my-value');
    await user.click(screen.getByRole('button', { name: /Create/ }));

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/faas'));
    expect(requests).toHaveLength(1);
    expect(requests[0].envVars).toEqual([
      { name: 'MY_VAR', source: 'value', value: 'my-value', resourceName: '', resourceKey: '' },
    ]);
  });

  it('shows a spinner instead of the form until the projects have loaded', () => {
    getProjectsStub({ wait: heldUntilTestEnds().held });

    render(
      <MemoryRouter>
        <FunctionCreatePage />
      </MemoryRouter>,
    );

    expect(screen.getByRole('progressbar')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /Project/ })).not.toBeInTheDocument();
  });

  it('offers the secrets and config maps of the chosen project', async () => {
    const user = userEvent.setup();
    withProjects('team-a', 'team-b');
    getSecretsStub({ byProject: { 'team-a': [{ name: 'db-credentials', keys: ['password'] }] } });
    getConfigMapsStub({ byProject: { 'team-a': [{ name: 'app-settings', keys: ['mode'] }] } });

    await renderPage();
    await user.selectOptions(screen.getByRole('combobox', { name: /Project/ }), 'team-a');
    await user.click(screen.getByRole('button', { name: /Add environment variable/ }));

    expect(await screen.findByRole('option', { name: 'db-credentials' })).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'app-settings' })).toBeInTheDocument();
  });

  it('shows why the projects could not be loaded instead of the form', async () => {
    getProjectsStub({ errorResponse: { message: 'failed to list projects', status: 502 } });

    await renderPage();

    expect(screen.getByText('Error loading projects')).toBeInTheDocument();
    expect(screen.getByText('failed to list projects')).toBeInTheDocument();
    expect(screen.queryByText(/no projects available/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create/ })).not.toBeInTheDocument();
  });

  it('shows the backend message when the user cannot read Secrets in the chosen project', async () => {
    const user = userEvent.setup();
    withProjects('team-a', 'team-b');
    getSecretsStub({
      errorResponse: { message: 'not allowed to list secrets in project team-a', status: 403 },
    });

    await renderPage();
    await user.selectOptions(screen.getByRole('combobox', { name: /Project/ }), 'team-a');

    expect(await screen.findByText('Error loading Secrets and ConfigMaps')).toBeInTheDocument();
    expect(screen.getByText('not allowed to list secrets in project team-a')).toBeInTheDocument();
  });

  it('shows the backend message when Secrets fail to load, separately from create errors', async () => {
    const user = userEvent.setup();
    withProjects('team-a', 'team-b');
    getSecretsStub({ errorResponse: { message: 'failed to list secrets', status: 502 } });

    await renderPage();
    await user.selectOptions(screen.getByRole('combobox', { name: /Project/ }), 'team-a');

    expect(await screen.findByText('Error loading Secrets and ConfigMaps')).toBeInTheDocument();
    expect(screen.getByText('failed to list secrets')).toBeInTheDocument();
    expect(screen.queryByText('Error creating function')).not.toBeInTheDocument();
  });

  it('drops a slow answer for a project the user has already moved away from', async () => {
    const user = userEvent.setup();
    withProjects('team-a', 'team-b');
    const teamA = heldUntilTestEnds();
    const requested = getSecretsStub({
      byProject: {
        'team-a': [{ name: 'team-a-secret', keys: ['k'] }],
        'team-b': [{ name: 'team-b-secret', keys: ['k'] }],
      },
      waitFor: { 'team-a': teamA.held },
    });

    await renderPage();
    const field = screen.getByRole('combobox', { name: /Project/ });
    await user.selectOptions(field, 'team-a');
    await waitFor(() => expect(requested).toContain('team-a'));
    await user.selectOptions(field, 'team-b');
    await user.click(screen.getByRole('button', { name: /Add environment variable/ }));
    expect(await screen.findByRole('option', { name: 'team-b-secret' })).toBeInTheDocument();

    teamA.release();
    await waitFor(() => expect(requested).toEqual(['team-a', 'team-b']));
    // Give the late answer a chance to land before asserting it did not.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(screen.getByRole('option', { name: 'team-b-secret' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'team-a-secret' })).not.toBeInTheDocument();
  });

  it('renders UserAvatar in header', async () => {
    noGithubUserStub();
    await renderPage();

    expect(await screen.findByTestId('user-avatar')).toBeInTheDocument();
  });

  it('hides form when the backend holds no credential', async () => {
    noGithubUserStub();
    await renderPage();

    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: /Owner/ })).not.toBeInTheDocument(),
    );
  });

  describe('project', () => {
    it('offers every project in a dropdown, system projects included', async () => {
      getProjectsStub({
        projects: ['kube-system', 'openshift-monitoring', 'team-a'],
        systemProjects: ['kube-system', 'openshift-monitoring'],
      });

      await renderPage();

      expect(screen.queryByRole('textbox', { name: /Project/ })).not.toBeInTheDocument();
      expect(screen.getByRole('combobox', { name: /Project/ })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: 'kube-system' })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: 'openshift-monitoring' })).toBeInTheDocument();
      expect(screen.getByRole('option', { name: 'team-a' })).toBeInTheDocument();
    });

    it('warns when a project the backend reports as a system project is picked', async () => {
      const user = userEvent.setup();
      getProjectsStub({
        projects: ['openshift-monitoring', 'team-a'],
        systemProjects: ['openshift-monitoring'],
      });

      await renderPage();
      expect(screen.queryByText(/system project/i)).not.toBeInTheDocument();
      await user.selectOptions(
        screen.getByRole('combobox', { name: /Project/ }),
        'openshift-monitoring',
      );

      expect(screen.getByText(/system project/i)).toBeInTheDocument();
    });

    it('does not warn about a system project for a normal project', async () => {
      const user = userEvent.setup();

      await renderPage();
      await user.selectOptions(screen.getByRole('combobox', { name: /Project/ }), 'my-functions');

      expect(screen.queryByText(/system project/i)).not.toBeInTheDocument();
    });

    it('does not block Create for a system project', async () => {
      const user = userEvent.setup();
      getProjectsStub({ projects: ['default', 'team-a'], systemProjects: ['default'] });

      await renderPage();
      await fillForm(user);

      expect(screen.getByText(/system project/i)).toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('button', { name: /Create/ })).toBeEnabled());
    });

    it('loads the Secrets of the project picked from the dropdown', async () => {
      const user = userEvent.setup();
      withProjects('team-a', 'team-b');
      getSecretsStub({ byProject: { 'team-b': [{ name: 'team-b-secret', keys: ['k'] }] } });

      await renderPage();
      await user.selectOptions(screen.getByRole('combobox', { name: /Project/ }), 'team-b');
      await user.click(screen.getByRole('button', { name: /Add environment variable/ }));

      expect(await screen.findByRole('option', { name: 'team-b-secret' })).toBeInTheDocument();
    });

    it('applies the picked project to the form', async () => {
      const user = userEvent.setup();
      withProjects('team-a', 'team-b');

      await renderPage();
      const dropdown = screen.getByRole('combobox', { name: /Project/ });
      await user.selectOptions(dropdown, 'team-a');

      expect(dropdown).toHaveValue('team-a');
      expect(registryInput()).toHaveValue(`${REGISTRY}team-a`);
    });

    describe('user with no projects', () => {
      it('explains that there is nothing to deploy into and offers no project control', async () => {
        withProjects();

        await renderPage();

        expect(screen.getByText(/no projects available/i)).toBeInTheDocument();
        expect(screen.queryByRole('textbox', { name: /Project/ })).not.toBeInTheDocument();
        expect(screen.queryByRole('combobox', { name: /Project/ })).not.toBeInTheDocument();
      });
    });

    describe('user with exactly one project', () => {
      it('derives the sole project, disables the field, and feeds the registry', async () => {
        withProjects('team-a');

        await renderPage();

        const input = screen.getByRole('textbox', { name: /Project/ });
        expect(input).toHaveValue('team-a');
        expect(input).toBeDisabled();
        // Nothing is selectable, so the value has to reach the form on its own, otherwise the
        // registry path and the submitted project would be empty.
        await waitFor(() => expect(registryInput()).toHaveValue(`${REGISTRY}team-a`));
      });

      it('lets the user submit without touching the project field', async () => {
        const user = userEvent.setup();
        withProjects('team-a');
        const requests = createFunctionStub();

        await renderPage();
        await user.type(screen.getByRole('textbox', { name: /Repository/ }), 'my-repo');
        await user.type(screen.getByRole('textbox', { name: /Branch/ }), 'main');
        await user.type(screen.getByRole('textbox', { name: /^Name$/ }), 'my-func');
        const create = screen.getByRole('button', { name: /Create/ });
        expect(create).toBeEnabled();
        await user.click(create);

        await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/faas'));
        expect(requests).toHaveLength(1);
        expect(requests[0].namespace).toBe('team-a');
      });
    });

    describe('console active namespace', () => {
      it('pre-selects the active namespace when it is one of the user projects', async () => {
        sdkTestDoubles.setActiveNamespace('team-b');
        withProjects('team-a', 'team-b');

        await renderPage();

        expect(screen.getByRole('combobox', { name: /Project/ })).toHaveValue('team-b');
        expect(registryInput()).toHaveValue(`${REGISTRY}team-b`);
      });

      it('does not pre-select a system project', async () => {
        sdkTestDoubles.setActiveNamespace('default');
        getProjectsStub({ projects: ['default', 'team-a'], systemProjects: ['default'] });

        await renderPage();

        expect(screen.getByRole('combobox', { name: /Project/ })).toHaveValue('');
      });

      it('leaves the field empty when the active namespace is not one of the user projects', async () => {
        sdkTestDoubles.setActiveNamespace('someone-elses');
        withProjects('team-a', 'team-b');

        await renderPage();

        expect(screen.getByRole('combobox', { name: /Project/ })).toHaveValue('');
      });
    });
  });
});

// -----------------------------------------------------------------------------
// Arrange helpers -------------------------------------------------------------
// -----------------------------------------------------------------------------
function withProjects(...projects: string[]) {
  getProjectsStub({ projects });
}

// Renders the page and waits for the project options to arrive from the backend, since the
// form is held back behind a spinner until then.
// A backend answer held back until release() is called, and released when the test ends at the
// latest, so no request is left pending after the test.
function heldUntilTestEnds() {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  onTestFinished(() => release());
  return { held, release };
}

async function renderPage() {
  const view = render(
    <MemoryRouter>
      <FunctionCreatePage />
    </MemoryRouter>,
  );
  await waitFor(() =>
    expect(screen.queryByRole('progressbar', { name: 'Loading' })).not.toBeInTheDocument(),
  );
  return view;
}

// The form appears only once the backend has confirmed a stored credential,
// so every flow through it waits for that answer first.
async function fillForm(user: ReturnType<typeof userEvent.setup>, project = 'default') {
  await screen.findByRole('textbox', { name: /Owner/ });
  await user.type(screen.getByRole('textbox', { name: /Repository/ }), 'my-repo');
  await user.type(screen.getByRole('textbox', { name: /Branch/ }), 'main');
  await user.type(screen.getByRole('textbox', { name: /^Name$/ }), 'my-func');
  await user.selectOptions(screen.getByRole('combobox', { name: /Project/ }), project);
}

function registryInput() {
  return screen.getByRole('textbox', { name: /Registry/ });
}
