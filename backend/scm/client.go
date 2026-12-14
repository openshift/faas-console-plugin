package scm

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"
)

var (
	ErrUnauthorized = errors.New("unauthorized")
	ErrRepoExists   = errors.New("repository already exists")
)

type Platform string

const (
	GitHub          Platform = "github"
	DefaultPlatform Platform = GitHub
)

type ClientFactory func(token string) Client

type Registry map[Platform]ClientFactory

func (r Registry) NewClient(platform Platform, token string) (Client, error) {
	factory, ok := r[platform]
	if !ok {
		return nil, fmt.Errorf("unsupported SCM: %q", platform)
	}
	return factory(token), nil
}

// Client returns an authenticated client for the given platform.
// Panics if the platform is not registered - use when the platform is statically known to be present.
func (r Registry) Client(platform Platform, token string) Client {
	client, err := r.NewClient(platform, token)
	if err != nil {
		panic(err)
	}
	return client
}

type Client interface {
	GetUser(ctx context.Context) (*User, error)
	ListRepos(ctx context.Context) ([]Repo, error)
	GetFileContent(ctx context.Context, owner, repo, ref, path string) (string, error)
	GetFiles(ctx context.Context, owner, repo, ref string) ([]FileEntry, error)
	PushFiles(ctx context.Context, owner, repo, branch, message string, files []FileEntry) error
	InitRepo(ctx context.Context, owner, name, branch string, topics []string) error
	StoreSecret(ctx context.Context, owner, repo, name, value string) error
	GetVariable(ctx context.Context, owner, repo, name string) (string, error)
	StoreVariable(ctx context.Context, owner, repo, name, value string) error
	DeleteRepo(ctx context.Context, owner, repo string) error
	WatchWorkflowRuns(ctx context.Context, workflowFilename string) (WorkflowWatch, error)
	DispatchWorkflow(ctx context.Context, owner, repo, workflowFileName, ref string) (DispatchedRun, error)
}

type Repo struct {
	Owner         string `json:"owner"`
	Name          string `json:"name"`
	URL           string `json:"url"`
	DefaultBranch string `json:"defaultBranch"`
}

func (r Repo) FullName() string { return r.Owner + "/" + r.Name }

type User struct {
	Login     string `json:"login"`
	AvatarURL string `json:"avatarUrl"`
	// TokenExpiresAt is when the token used to fetch the user stops working,
	// or zero when the provider did not say (a token that never expires).
	TokenExpiresAt time.Time `json:"-"`
}

type FileEntry struct {
	Path    string `json:"path"`
	Mode    string `json:"mode"` // Git modes: "100644" regular, "100755" executable, "120000" symlink
	Content string `json:"content"`
	Type    string `json:"type"`
	Deleted bool   `json:"deleted,omitempty"`
}

type WorkflowRunsEvent struct {
	Runs map[string]WorkflowRun
	Err  error
}

type WorkflowWatch interface {
	ResultChan() <-chan WorkflowRunsEvent
	Stop()
}

type WorkflowWatchStub struct {
	C chan WorkflowRunsEvent
	o sync.Once
}

func (w *WorkflowWatchStub) ResultChan() <-chan WorkflowRunsEvent { return w.C }
func (w *WorkflowWatchStub) Stop() {
	w.o.Do(func() {
		close(w.C)
	})
}

type WorkflowRunStatus int

const (
	None WorkflowRunStatus = iota
	InProgress
	Succeeded
	Failed
)

// String renders the status field of a workflow-run-status frame, so these
// strings are the SSE contract the frontend parses. Changing one means
// changing both ends at once; the handler tests assert each of them on the
// wire.
func (b WorkflowRunStatus) String() string {
	switch b {
	case None:
		return "None"
	case InProgress:
		return "InProgress"
	case Succeeded:
		return "Succeeded"
	case Failed:
		return "Failed"
	}
	return fmt.Sprintf("unknown WorkflowRunStatus: %d", b)
}

// WorkflowRun is the latest GitHub Actions run of a specific workflow file on a
// repo branch. A nil *WorkflowRun means the workflow has no runs on that branch
// (including when the workflow file does not exist in the repo).
type WorkflowRun struct {
	// ID is the GitHub run ID; 0 when there is no run. Run IDs increase with
	// every new run, so they order runs of the same workflow.
	ID      int64
	Status  WorkflowRunStatus
	HTMLURL string
	Error   error
}

// DispatchedRun identifies the workflow run a workflow_dispatch event started.
// Both fields are zero when the SCM does not report run details.
type DispatchedRun struct {
	ID      int64
	HTMLURL string
}

type ClientStub struct {
	OnGetUser           func(ctx context.Context) (*User, error)
	OnListRepos         func(ctx context.Context) ([]Repo, error)
	OnGetFileContent    func(ctx context.Context, owner, repo, ref, path string) (string, error)
	OnGetFiles          func(ctx context.Context, owner, repo, ref string) ([]FileEntry, error)
	OnPushFiles         func(ctx context.Context, owner, repo, branch, message string, files []FileEntry) error
	OnInitRepo          func(ctx context.Context, owner, name, branch string, topics []string) error
	OnStoreSecret       func(ctx context.Context, owner, repo, name, value string) error
	OnGetVariable       func(ctx context.Context, owner, repo, name string) (string, error)
	OnStoreVariable     func(ctx context.Context, owner, repo, name, value string) error
	OnDeleteRepo        func(ctx context.Context, owner, repo string) error
	OnWatchWorkflowRuns func(ctx context.Context, workflowFilename string) (WorkflowWatch, error)
	OnDispatchWorkflow  func(ctx context.Context, owner, repo, workflowFileName, ref string) (DispatchedRun, error)
}

func (s *ClientStub) GetUser(ctx context.Context) (*User, error) {
	if s.OnGetUser != nil {
		return s.OnGetUser(ctx)
	}
	return &User{}, nil
}

func (s *ClientStub) ListRepos(ctx context.Context) ([]Repo, error) {
	if s.OnListRepos != nil {
		return s.OnListRepos(ctx)
	}
	return nil, nil
}

func (s *ClientStub) GetFileContent(ctx context.Context, owner, repo, ref, path string) (string, error) {
	if s.OnGetFileContent != nil {
		return s.OnGetFileContent(ctx, owner, repo, ref, path)
	}
	return "", nil
}

func (s *ClientStub) GetFiles(ctx context.Context, owner, repo, ref string) ([]FileEntry, error) {
	if s.OnGetFiles != nil {
		return s.OnGetFiles(ctx, owner, repo, ref)
	}
	return nil, nil
}

func (s *ClientStub) PushFiles(ctx context.Context, owner, repo, branch, message string, files []FileEntry) error {
	if s.OnPushFiles != nil {
		return s.OnPushFiles(ctx, owner, repo, branch, message, files)
	}
	return nil
}

func (s *ClientStub) InitRepo(ctx context.Context, owner, name, branch string, topics []string) error {
	if s.OnInitRepo != nil {
		return s.OnInitRepo(ctx, owner, name, branch, topics)
	}
	return nil
}

func (s *ClientStub) StoreSecret(ctx context.Context, owner, repo, name, value string) error {
	if s.OnStoreSecret != nil {
		return s.OnStoreSecret(ctx, owner, repo, name, value)
	}
	return nil
}

func (s *ClientStub) GetVariable(ctx context.Context, owner, repo, name string) (string, error) {
	if s.OnGetVariable != nil {
		return s.OnGetVariable(ctx, owner, repo, name)
	}
	return "", nil
}

func (s *ClientStub) StoreVariable(ctx context.Context, owner, repo, name, value string) error {
	if s.OnStoreVariable != nil {
		return s.OnStoreVariable(ctx, owner, repo, name, value)
	}
	return nil
}

func (s *ClientStub) DeleteRepo(ctx context.Context, owner, repo string) error {
	if s.OnDeleteRepo != nil {
		return s.OnDeleteRepo(ctx, owner, repo)
	}
	return nil
}

func (s *ClientStub) WatchWorkflowRuns(ctx context.Context, workflowFilename string) (WorkflowWatch, error) {
	if s.OnWatchWorkflowRuns != nil {
		return s.OnWatchWorkflowRuns(ctx, workflowFilename)
	}
	w := WorkflowWatchStub{C: make(chan WorkflowRunsEvent)}
	w.Stop()
	return &w, nil
}

func (s *ClientStub) DispatchWorkflow(ctx context.Context, owner, repo, workflowFileName, ref string) (DispatchedRun, error) {
	if s.OnDispatchWorkflow != nil {
		return s.OnDispatchWorkflow(ctx, owner, repo, workflowFileName, ref)
	}
	return DispatchedRun{}, nil
}
