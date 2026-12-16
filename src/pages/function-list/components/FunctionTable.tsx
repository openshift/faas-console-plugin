import {
  ErrorStatus,
  InfoStatus,
  K8sResourceCommon,
  SuccessStatus,
  useDeleteModal,
} from '@openshift-console/dynamic-plugin-sdk';
import {
  ActionList,
  ActionListItem,
  Button,
  Content,
  Flex,
  Icon,
  Tooltip,
} from '@patternfly/react-core';
import {
  ExclamationTriangleIcon,
  PencilAltIcon,
  PlayIcon,
  PowerOffIcon,
  RhUiSyncIcon,
} from '@patternfly/react-icons';
import { Table, Tbody, Td, Th, Thead, Tr } from '@patternfly/react-table';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FunctionSource } from '../../../common/types';
import { Function, FunctionStatus, functionKey } from '../types';

export function FunctionTable({
  functions,
  onEdit,
  onDeploy,
  showNamespace,
}: {
  functions: Function[];
  onEdit: (name: string) => void;
  onDeploy: (fn: Function) => Promise<void>;
  showNamespace: boolean;
}) {
  const { t } = useTranslation('plugin__console-functions-plugin');

  const columns = [
    t('Name'),
    ...(showNamespace ? [t('Namespace')] : []),
    t('Runtime'),
    t('Status'),
    t('URL'),
    t('Replicas'),
    t('Actions'),
  ];

  return (
    <Table aria-label={t('Functions')} isStriped>
      <Thead>
        <Tr>
          {columns.map((col) => (
            <Th key={col}>{col}</Th>
          ))}
        </Tr>
      </Thead>
      <Tbody>
        {functions.map((fn) => (
          <Tr key={functionKey(fn)}>
            <Td dataLabel={t('Name')}>{fn.name || fn.repoName}</Td>
            {showNamespace && (
              <Td dataLabel={t('Namespace')}>
                <TextOrDash value={fn.namespace} />
              </Td>
            )}
            <Td dataLabel={t('Runtime')}>
              <TextOrDash value={fn.runtime} />
            </Td>
            <Td dataLabel={t('Status')}>
              <StatusCell functionStatus={fn.status} repoError={fn.error} />
            </Td>
            <Td dataLabel={t('URL')}>
              <UrlCell url={fn.routeURL} />
            </Td>
            <Td dataLabel={t('Replicas')}>{fn.replicas ?? '—'}</Td>
            <Td dataLabel={t('Actions')} isActionCell>
              <ActionList isIconList>
                <ActionListItem>
                  <EditActionButton source={fn.source} repoName={fn.repoName} onEdit={onEdit} />
                </ActionListItem>
                <ActionListItem>
                  <DeployToggleButton fn={fn} onDeploy={onDeploy} />
                </ActionListItem>
              </ActionList>
            </Td>
          </Tr>
        ))}
      </Tbody>
    </Table>
  );
}

function TextOrDash({ value }: { value?: string }) {
  return <>{value || '—'}</>;
}

function StatusCell({
  functionStatus,
  repoError,
}: {
  functionStatus: FunctionStatus;
  repoError?: string;
}) {
  const { t } = useTranslation('plugin__console-functions-plugin');
  // Repo-level error (e.g. broken func.yaml): error is primary, workflow is secondary.
  // Entries with error never have cluster data (no name to match against ksvc labels).
  if (repoError) {
    const repoErrorStatus = (
      <Tooltip content={repoError}>
        <span className="pf-v6-u-display-inline-flex">
          <ErrorStatus title={t('Error')} />
        </span>
      </Tooltip>
    );
    const workflow = workflowStatus();
    return workflow ? (
      <Flex alignItems={{ default: 'alignItemsCenter' }} gap={{ default: 'gapSm' }}>
        {repoErrorStatus}
        {workflow}
      </Flex>
    ) : (
      repoErrorStatus
    );
  }
  const cluster = clusterStatus();
  const workflow = workflowStatus();
  return workflow ? (
    <Flex alignItems={{ default: 'alignItemsCenter' }} gap={{ default: 'gapSm' }}>
      {cluster}
      {workflow}
    </Flex>
  ) : (
    cluster
  );
  function workflowStatus(): React.ReactNode {
    const label = workflowRunLabel(functionStatus.workflow.status, t);
    switch (functionStatus.workflow.status) {
      case 'Unknown':
      case 'None':
      case 'Succeeded':
        return null;
      case 'InProgress':
        return (
          <Tooltip content={label}>
            <Icon role="img" aria-label={label}>
              <RhUiSyncIcon className="co-spin" />
            </Icon>
          </Tooltip>
        );
      case 'Failed': {
        const icon = (
          <Icon status="danger">
            <ExclamationTriangleIcon />
          </Icon>
        );
        return (
          <Tooltip content={label}>
            {functionStatus.workflow.url ? (
              <a
                href={functionStatus.workflow.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={label}
              >
                {icon}
              </a>
            ) : (
              icon
            )}
          </Tooltip>
        );
      }
    }
  }
  function clusterStatus(): React.ReactNode {
    switch (functionStatus.cluster.status) {
      case 'NotDeployed':
        return <InfoStatus title={t('NotDeployed')} />;
      case 'Running':
        return <SuccessStatus title={t('Running')} />;
      // Scaled to zero is still deployed (it scales up on the next request),
      // so it shares Running's success styling.
      case 'ScaledToZero':
        return <SuccessStatus title={t('ScaledToZero')} />;
      case 'Deploying':
        return <InfoStatus title={t('Deploying')} />;
      case 'Undeploying':
        return <InfoStatus title={t('Undeploying')} />;
      case 'Error': {
        const status = <ErrorStatus title={t('Error')} />;
        return functionStatus.cluster.error ? (
          <Tooltip content={functionStatus.cluster.error.message}>
            <span className="pf-v6-u-display-inline-flex">{status}</span>
          </Tooltip>
        ) : (
          status
        );
      }
    }
  }
}

/**
 * workflowRunLabel describes a workflow run state. The status cell and the
 * Deploy button both use it, so a run reads the same wherever it shows up.
 * Succeeded needs no description. Unknown and None have no status cell
 * indicator; they are described where they block Deploy.
 */
function workflowRunLabel(
  status: FunctionStatus['workflow']['status'],
  t: (key: string) => string,
): string | undefined {
  switch (status) {
    case 'Unknown':
      return t('Checking the latest workflow run');
    case 'None':
      return t('Waiting for the first workflow run');
    case 'InProgress':
      return t('Workflow run in progress');
    case 'Failed':
      return t('Latest workflow run failed');
    case 'Succeeded':
      return undefined;
  }
}

function UrlCell({ url }: { url?: string }) {
  if (!url) return <TextOrDash />;

  const hostname = new URL(url).hostname.split('.')[0];
  return (
    <a href={url} target="_blank" rel="noopener noreferrer">
      {hostname}
    </a>
  );
}

function EditActionButton({
  source,
  repoName,
  onEdit,
}: {
  source: FunctionSource;
  repoName?: string;
  onEdit: (name: string) => void;
}) {
  const { t } = useTranslation('plugin__console-functions-plugin');
  const isDisabled = source === 'cluster';

  const button = (
    <Button
      variant="secondary"
      aria-label={t('Edit')}
      icon={<PencilAltIcon />}
      // must use isAriaDisabled instead of isDisabled or the tooltip won't
      // show because for natively disabled buttons no mouse event on hover
      // is dispatched
      isAriaDisabled={isDisabled}
      onClick={() => {
        if (!isDisabled && repoName) onEdit(repoName);
      }}
      isCircle
      size="sm"
    />
  );

  return isDisabled ? (
    <Tooltip content={t('No source repository to edit')}>{button}</Tooltip>
  ) : (
    button
  );
}

/**
 * DeployToggleButton shows the one deployment action valid for the function's
 * current state: Undeploy when it runs on the cluster, Deploy when it does not.
 * The label is derived from status, never held locally, so a cancelled undeploy
 * or a just-dispatched deploy keeps showing the action that matches the cluster.
 */
function DeployToggleButton({
  fn,
  onDeploy,
}: {
  fn: Function;
  onDeploy: (fn: Function) => Promise<void>;
}) {
  const { t } = useTranslation('plugin__console-functions-plugin');
  const { mode, disabledReason, deploy, undeploy } = useDeployToggle(fn, onDeploy);

  if (mode === 'undeploy') {
    return (
      <Button
        variant="secondary"
        isDanger
        aria-label={t('Undeploy')}
        icon={<PowerOffIcon />}
        onClick={undeploy}
        size="sm"
        isCircle
      />
    );
  }

  const button = (
    <Button
      variant="secondary"
      aria-label={t('Deploy')}
      icon={<PlayIcon />}
      onClick={deploy}
      // isAriaDisabled keeps the button hoverable so the tooltip can explain why
      isAriaDisabled={disabledReason !== undefined}
      size="sm"
      isCircle
    />
  );

  return disabledReason ? <Tooltip content={disabledReason}>{button}</Tooltip> : button;
}

function useDeployToggle(
  fn: Function,
  onDeploy: (fn: Function) => Promise<void>,
): {
  mode: 'deploy' | 'undeploy';
  disabledReason?: string;
  deploy: () => void;
  undeploy: () => void;
} {
  const { t } = useTranslation('plugin__console-functions-plugin');
  const [isDeploying, setIsDeploying] = useState(false);
  const launchUndeploy = useDeleteModal(
    fn.mainResource as K8sResourceCommon,
    undefined,
    <Content component="p">
      {t(
        'Undeploying removes the running function and its Knative Service from the cluster. The GitHub repository and its code remain, so you can redeploy it later.',
      )}
    </Content>,
    t('Undeploy'),
  );

  const clusterStatus = fn.status.cluster.status;
  if (clusterStatus === 'Running' || clusterStatus === 'ScaledToZero') {
    return {
      mode: 'undeploy',
      deploy: () => {},
      undeploy: () => launchUndeploy(),
    };
  }

  const disabledReason = deployDisabledReason();

  const deploy = () => {
    if (disabledReason || isDeploying) return;
    setIsDeploying(true);
    onDeploy(fn).finally(() => setIsDeploying(false));
  };

  return { mode: 'deploy', disabledReason, deploy, undeploy: () => {} };

  // Deploy needs a function that is not on the cluster, a repository to dispatch
  // to, and a finished latest workflow run: 'Unknown' means the watch has not
  // reported the repository yet, 'None' that its first run (started by the
  // initial push) has not appeared yet, and 'InProgress' that a run, possibly
  // the one just dispatched, is still going.
  function deployDisabledReason(): string | undefined {
    const deployable = clusterStatus === 'NotDeployed' || clusterStatus === 'Error';
    if (!deployable) return t('Function is not ready to deploy yet');
    if (fn.source === 'cluster' || !fn.owner || !fn.repoName || !fn.branch) {
      return t('No source repository to deploy');
    }
    if (isDeploying) return t('Starting the deploy');
    // A finished run (Succeeded or Failed) allows a deploy. Any other run state
    // blocks it and is described exactly as the status cell describes it.
    const workflow = fn.status.workflow.status;
    return workflow === 'Succeeded' || workflow === 'Failed'
      ? undefined
      : workflowRunLabel(workflow, t);
  }
}
