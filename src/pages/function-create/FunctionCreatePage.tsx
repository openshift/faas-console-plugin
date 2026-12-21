import {
  DocumentTitle,
  ListPageHeader,
  useActiveNamespace,
} from '@openshift-console/dynamic-plugin-sdk';
import { Alert, Bullseye, PageSection, Spinner } from '@patternfly/react-core';
import { useContext, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import {
  createFunction,
  getConfigMaps,
  getProjects,
  getSecrets,
} from '../../common/clients/functionsClient';
import { UserAvatar } from '../../common/components/UserAvatar';
import { AuthContext, AuthProvider } from '../../common/context/AuthProvider';
import { errorMessage } from '../../common/errors';
import { EnvVar, K8sKeyedResource, ProjectOptions } from '../../common/types';
import { CreateFunctionForm } from './components/CreateFunctionForm';
import { CreateFunctionFormData, PlainEnvVar, ResourceEnvVar } from './types';

export default function FunctionCreatePage() {
  return (
    <AuthProvider>
      <FunctionCreatePageContent />
    </AuthProvider>
  );
}

function FunctionCreatePageContent() {
  const { t } = useTranslation('plugin__console-functions-plugin');
  const {
    isSubmitting,
    submitError,
    projectsError,
    resourcesError,
    handleSubmit,
    handleCancel,
    isAuthenticated,
    secrets,
    configMaps,
    resourcesProject,
    projects,
    systemProjects,
    initialProject,
    onPickProject,
    projectsLoaded,
  } = useFunctionCreatePage();

  const renderContent = () => {
    if (!isAuthenticated || projectsError) return null;

    if (!projectsLoaded) {
      return (
        <Bullseye>
          <Spinner aria-label={t('Loading')} size="lg" />
        </Bullseye>
      );
    }
    return (
      <CreateFunctionForm
        secrets={secrets}
        configMaps={configMaps}
        resourcesProject={resourcesProject}
        onSubmit={handleSubmit}
        onCancel={handleCancel}
        onPickProject={onPickProject}
        isSubmitting={isSubmitting}
        projects={projects}
        systemProjects={systemProjects}
        initialProject={initialProject}
      />
    );
  };

  return (
    <>
      <DocumentTitle>{t('Create function')}</DocumentTitle>
      <ListPageHeader title={t('Create function')}>
        <UserAvatar />
      </ListPageHeader>
      <PageSection>
        {submitError && (
          <Alert variant="danger" title={t('Error creating function')} isInline>
            {submitError}
          </Alert>
        )}
        {projectsError && (
          <Alert variant="danger" title={t('Error loading projects')} isInline>
            {projectsError}
          </Alert>
        )}
        {resourcesError && (
          <Alert variant="danger" title={t('Error loading Secrets and ConfigMaps')} isInline>
            {resourcesError}
          </Alert>
        )}
        {renderContent()}
      </PageSection>
    </>
  );
}

function useFunctionCreatePage() {
  const navigate = useNavigate();
  const isAuthenticated = useContext(AuthContext).isAuthenticated;

  const {
    projects,
    systemProjects,
    loaded: projectsLoaded,
    error: projectsError,
  } = useProjectOptions();

  const [activeNamespace] = useActiveNamespace();
  const initialProject = resolveInitialProject(projects, systemProjects, activeNamespace);

  // null until the user picks a project; until then the field shows the prefill.
  const [pickedProject, setPickedProject] = useState<string | null>(null);

  const {
    project: resourcesProject,
    secrets,
    configMaps,
    error: resourcesError,
  } = useSecretsAndConfigMaps(pickedProject ?? initialProject);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const handleSubmit = async (data: CreateFunctionFormData) => {
    setIsSubmitting(true);
    setSubmitError(null);

    try {
      await createFunction({
        name: data.name,
        runtime: data.runtime,
        registry: data.registry,
        namespace: data.project,
        branch: data.branch,
        owner: data.owner,
        repo: data.repo,
        envVars: toEnvVars(data.plainEnvVars, data.secretEnvVars, data.configMapEnvVars),
      });

      navigate('/faas');
    } catch (err) {
      setSubmitError(errorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancel = () => {
    navigate('/faas');
  };

  return {
    isSubmitting,
    submitError,
    projectsError,
    resourcesError,
    handleSubmit,
    handleCancel,
    onPickProject: setPickedProject,
    isAuthenticated,
    secrets,
    configMaps,
    resourcesProject,
    projects,
    systemProjects,
    initialProject,
    projectsLoaded,
  };
}

// The console's active namespace is suggested when it is one of the user's projects, but a
// system project is never suggested. A user with a single project gets that one.
function resolveInitialProject(
  projects: string[],
  systemProjects: string[],
  activeNamespace: string,
): string {
  if (
    activeNamespace &&
    projects.includes(activeNamespace) &&
    !systemProjects.includes(activeNamespace)
  )
    return activeNamespace;
  if (projects.length === 1) return projects[0];
  return '';
}

function toEnvVars(
  plain: PlainEnvVar[],
  secrets: ResourceEnvVar[],
  configMaps: ResourceEnvVar[],
): EnvVar[] | undefined {
  const result = [
    ...plain
      .filter((e) => e.name && e.value)
      .map((e) => ({
        name: e.name,
        source: 'value' as const,
        value: e.value,
        resourceName: '',
        resourceKey: '',
      })),
    ...secrets
      .filter((e) => e.name && e.resourceName && e.resourceKey)
      .map((e) => ({
        name: e.name,
        source: 'secret' as const,
        value: '',
        resourceName: e.resourceName,
        resourceKey: e.resourceKey,
      })),
    ...configMaps
      .filter((e) => e.name && e.resourceName && e.resourceKey)
      .map((e) => ({
        name: e.name,
        source: 'configMap' as const,
        value: '',
        resourceName: e.resourceName,
        resourceKey: e.resourceKey,
      })),
  ];
  return result.length > 0 ? result : undefined;
}

// The projects the user can deploy into, as reported by the backend.
function useProjectOptions() {
  const [options, setOptions] = useState<ProjectOptions>({ projects: [], systemProjects: [] });
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    (async () => {
      try {
        setOptions(await getProjects());
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  return { ...options, loaded, error };
}

interface ProjectResources {
  project: string;
  secrets: K8sKeyedResource[];
  configMaps: K8sKeyedResource[];
  error?: string;
}

// The Secrets and ConfigMaps of project. The returned project says which project the lists
// belong to; it is empty until the current project has answered.
function useSecretsAndConfigMaps(project: string) {
  const [result, setResult] = useState<ProjectResources>();

  useEffect(() => {
    if (!project) return;
    // The user can pick another project before the answer arrives, so a slow answer for an
    // earlier project must not land after the answer for the current one.
    let stale = false;

    (async () => {
      try {
        const [secrets, configMaps] = await Promise.all([
          getSecrets(project),
          getConfigMaps(project),
        ]);
        if (!stale) setResult({ project, secrets, configMaps });
      } catch (err) {
        if (!stale) setResult({ project, secrets: [], configMaps: [], error: errorMessage(err) });
      }
    })();

    return () => {
      stale = true;
    };
  }, [project]);

  if (result?.project !== project) return { project: '', secrets: [], configMaps: [] };
  return result;
}
