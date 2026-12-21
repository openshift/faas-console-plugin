import {
  CodeEditor,
  DocumentTitle,
  ListPageHeader,
  useActiveNamespace,
} from '@openshift-console/dynamic-plugin-sdk';
import type { Language } from '@patternfly/react-code-editor';
import {
  DescriptionList,
  DescriptionListDescription,
  DescriptionListGroup,
  DescriptionListTerm,
  EmptyState,
  EmptyStateBody,
  PageSection,
  Sidebar,
  SidebarContent,
  SidebarPanel,
} from '@patternfly/react-core';
import { CodeIcon } from '@patternfly/react-icons';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useParams } from 'react-router';
import { getFiles, listFunctions, putFiles } from '../../common/clients/functionsClient';
import { UserAvatar } from '../../common/components/UserAvatar';
import { AuthProvider } from '../../common/context/AuthProvider';
import { FileEntry, FunctionMetadata } from '../../common/types';
import { EditToolbar } from './components/EditToolbar';
import { FileTreeView } from './components/FileTreeView';

// --- page component ---

export default function FunctionEditPage() {
  return (
    <AuthProvider>
      <FunctionEditPageContent />
    </AuthProvider>
  );
}

function FunctionEditPageContent() {
  const { t } = useTranslation('plugin__console-functions-plugin');
  const state = useFunctionEditPage();

  return (
    <>
      <DocumentTitle>{t('Edit function')}</DocumentTitle>
      <ListPageHeader title={`${t('Edit function')}`}>
        <UserAvatar />
      </ListPageHeader>
      <PageSection>
        <EditToolbar hasChanges={state.hasChanges} onSave={state.saveFiles} />
        <Sidebar hasGutter hasBorder>
          <SidebarPanel width={{ default: 'width_25' }}>
            {state.repoInfo && (
              <DescriptionList isHorizontal isCompact>
                <DescriptionListGroup>
                  <DescriptionListTerm>{t('Repository')}</DescriptionListTerm>
                  <DescriptionListDescription>
                    <a href={state.repoInfo.repoURL} target="_blank" rel="noopener noreferrer">
                      {state.repoInfo.owner}/{state.repoInfo.repoName}
                    </a>
                  </DescriptionListDescription>
                </DescriptionListGroup>
                <DescriptionListGroup>
                  <DescriptionListTerm>{t('Branch')}</DescriptionListTerm>
                  <DescriptionListDescription>
                    {state.repoInfo.defaultBranch}
                  </DescriptionListDescription>
                </DescriptionListGroup>
              </DescriptionList>
            )}
            <FileTreeView
              files={state.files}
              selectedPath={state.selectedPath}
              dirtyPaths={state.dirtyPaths}
              isLoading={state.isLoading}
              onSelect={state.onFileSelect}
              onDelete={state.onFileDelete}
            />
          </SidebarPanel>
          <SidebarContent>
            <CodeEditor
              value={state.selectedContent}
              language={state.selectedLanguage}
              onChange={state.onFileChange}
              height="70vh"
              showEditor={!!state.selectedPath}
              emptyState={
                <EmptyState icon={CodeIcon} titleText={t('Start editing')} variant="lg">
                  <EmptyStateBody>
                    {t('Select a file from the tree view to start editing.')}
                  </EmptyStateBody>
                </EmptyState>
              }
              isLanguageLabelVisible
              editorProps={{
                beforeMount: (monaco) => {
                  // SRVOCF-1007: the OCP console does not bundle Monaco's TS worker.
                  // Disable all worker-dependent features for JS/TS so the missing
                  // worker is never requested. Monarch syntax highlighting is unaffected.
                  monaco.languages.typescript.javascriptDefaults.setModeConfiguration({});
                  monaco.languages.typescript.typescriptDefaults.setModeConfiguration({});
                },
              }}
            />
          </SidebarContent>
        </Sidebar>
      </PageSection>
    </>
  );
}

// --- page hook ---

interface FunctionEditPageState {
  files: FileEntry[];
  selectedPath: string | null;
  selectedContent: string;
  selectedLanguage: Language;
  dirtyPaths: Set<string>;
  hasChanges: boolean;
  isLoading: boolean;
  repoInfo: FunctionMetadata | undefined;
  onFileSelect: (path: string) => void;
  onFileChange: (content: string) => void;
  onFileDelete: (path: string) => void;
  saveFiles: () => Promise<void>;
}

function useFunctionEditPage(): FunctionEditPageState {
  const { name: repoName } = useParams<{ name: string }>();

  const [files, setFiles] = useState<FileEntry[]>([]);
  const [originalFiles, setOriginalFiles] = useState<FileEntry[]>([]);
  const [repoInfo, setRepoInfo] = useState<FunctionMetadata>();
  const [selectedPath, setSelectedPath] = useState<string>('');
  const [isLoading, setIsLoading] = useState(true);

  const [namespace] = useActiveNamespace();

  const originalByPath = new Map(originalFiles.map((f) => [f.path, f]));
  const currentPaths = new Set(files.map((f) => f.path));
  const deletedFiles = originalFiles
    .filter((f) => !currentPaths.has(f.path))
    .map((f) => ({ ...f, deleted: true as const }));
  const dirtyFiles = new Set(
    files
      .filter((f) => {
        const orig = originalByPath.get(f.path);
        return orig && f.content !== orig.content;
      })
      .map((f) => f.path),
  );
  const hasChanges = dirtyFiles.size > 0 || deletedFiles.length > 0;

  const selectedFile = files.find((f) => f.path === selectedPath);
  const selectedContent = selectedFile?.content ?? '';
  const selectedLanguage = getLanguageFromPath(selectedPath);

  useEffect(() => {
    let ignore = false;

    async function loadFiles() {
      let repo: { content: FileEntry[]; info: FunctionMetadata };
      try {
        repo = await resolveRepoContent(repoName!, namespace);
      } catch {
        if (!ignore) setIsLoading(false);
        return;
      }
      if (ignore) return;

      if (repo.content.length === 0) {
        setIsLoading(false);
        return;
      }

      setFiles(repo.content);
      setOriginalFiles(repo.content.map((f) => ({ ...f })));
      setRepoInfo(repo.info);
      setSelectedPath(
        // If the runtime is missing there is likely a func.yaml parsing issue
        // so we open the func.yaml that the user can fix it. Error handling
        // with an alert will be added in a separate story.
        repo.info.runtime ? determineHandler(repo.content, repo.info.runtime) : 'func.yaml',
      );
      setIsLoading(false);
    }

    loadFiles();
    return () => {
      ignore = true;
    };
  }, [repoName, namespace]);

  const onFileSelect = (path: string) => {
    setSelectedPath(path);
  };

  const onFileChange = (content: string) => {
    if (!selectedPath) return;
    setFiles((prev) => prev.map((f) => (f.path === selectedPath ? { ...f, content } : f)));
  };

  const onFileDelete = useCallback(
    (path: string) => {
      const dirPrefix = path + '/';
      const pathsToDelete = new Set(
        files.filter((f) => f.path === path || f.path.startsWith(dirPrefix)).map((f) => f.path),
      );
      if (pathsToDelete.size === 0) return;
      setFiles((prev) => prev.filter((f) => !pathsToDelete.has(f.path)));
      if (selectedPath && pathsToDelete.has(selectedPath)) setSelectedPath('');
    },
    [files, selectedPath],
  );

  const saveFiles = async () => {
    if (!repoInfo) return;
    await putFiles(
      repoInfo.owner!,
      repoInfo.repoName!,
      [...files, ...deletedFiles],
      'Update function files',
      repoInfo.defaultBranch!,
    );
    setOriginalFiles(files.map((f) => ({ ...f })));
  };

  return {
    files,
    selectedPath,
    selectedContent,
    selectedLanguage,
    dirtyPaths: dirtyFiles,
    hasChanges,
    isLoading,
    repoInfo,
    onFileSelect,
    onFileChange,
    onFileDelete,
    saveFiles,
  };
}

function getLanguageFromPath(path: string): Language {
  const extensionMap: Record<string, string> = {
    js: 'javascript',
    jsx: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    ts: 'typescript',
    tsx: 'typescript',
    go: 'go',
    py: 'python',
    java: 'java',
    properties: 'ini',
    yaml: 'yaml',
    yml: 'yaml',
    json: 'json',
    md: 'markdown',
    sh: 'shell',
    bash: 'shell',
    html: 'html',
    css: 'css',
    xml: 'xml',
    toml: 'plaintext',
    txt: 'plaintext',
  };

  const filenameMap: Record<string, string> = {
    Dockerfile: 'dockerfile',
    Makefile: 'plaintext',
    mvnw: 'shell',
  };

  const filename = path.split('/').pop() ?? '';
  if (filenameMap[filename]) return filenameMap[filename] as Language;

  const ext = filename.split('.').pop() ?? '';
  return (extensionMap[ext] ?? 'plaintext') as Language;
}

async function resolveRepoContent(
  repoName: string,
  namespace: string,
): Promise<{ content: FileEntry[]; info: FunctionMetadata }> {
  const items = await listFunctions(namespace);
  const item = items.find((r) => r.repoName === repoName);
  if (!item) throw new Error(`repository ${repoName} not found`);

  return {
    content: await getFiles(item.owner!, item.repoName!),
    info: item,
  };
}

function determineHandler(loadedFiles: FileEntry[], runtime: string): string {
  const handlerMap: Record<string, string> = {
    node: 'index.js',
    python: 'function/func.py',
    go: 'handle.go',
    quarkus: 'src/main/java/functions/Function.java',
  };
  const handlerPath = handlerMap[runtime];
  if (handlerPath && loadedFiles.find((f) => f.path === handlerPath)) return handlerPath;
  return '';
}
