package functions

import (
	"context"
	"fmt"
	"io"

	"knative.dev/func/pkg/builders"
	cigithub "knative.dev/func/pkg/ci/github"
	fn "knative.dev/func/pkg/functions"

	"github.com/openshift/faas-console-plugin/backend/config"
	"github.com/openshift/faas-console-plugin/backend/scm"
)

const WorkflowFilename = cigithub.DefaultGitHubWorkflowFilename

var ciGenerators = map[scm.Platform]func(string, ScaffoldConfig) error{
	scm.GitHub: generateGithubCIFiles,
}

func generateGithubCIFiles(dir string, cfg ScaffoldConfig) error {
	gen := cigithub.NewWorkflowGenerator(
		cigithub.WithWorkflowConfig(cigithub.WorkflowConfig{
			Branch:        cfg.Branch,
			RegistryLogin: !cfg.InternalRegistry,
			TestStep:      cigithub.DefaultTestStep,
			Builder:       builders.S2I,
			// Lets the console trigger a deploy without a push (workflow_dispatch).
			WorkflowDispatch: true,
			// The operator-configured productized binary URL; when set, the
			// generated workflow downloads func from it instead of an upstream released binary
			BinarySource:  config.FuncBinarySource,
			BinarySubpath: config.FuncBinarySubpath,
		}),
		cigithub.WithMessageWriter(io.Discard),
	)
	if err := gen.Generate(context.Background(), fn.Function{
		Root:    dir,
		Runtime: cfg.Runtime,
	}); err != nil {
		return fmt.Errorf("generate CI workflow: %w", err)
	}
	return nil
}
