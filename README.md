# Serverless Functions Console

A Functions-as-a-Service PoC UI for the OpenShift Web Console. Developers create, edit, and deploy serverless functions without CLI knowledge.

Built as an [OpenShift Console dynamic plugin](https://github.com/openshift/console/tree/main/frontend/packages/console-dynamic-plugin-sdk) using Go, React, TypeScript, and PatternFly 6.

## Team Values

- Support each other and find time for each other
- Deliver technical excellence
- Communicate often and speak freely without hesitation
- Care about bringing value to the customer

## Guides

| Guide | Description |
|-------|-------------|
| [Ways of Working](docs/WAYS_OF_WORKING.md) | PM roles and rotation, issue tracking, ceremonies, pull requests |
| [Refactoring Workflow](docs/WAYS_OF_WORKING.md#refactoring-workflow) | How and when to refactor |
| [Architecture](docs/ARCHITECTURE.md) | Layered architecture, dependency rules, and React patterns |
| [Style Guide](docs/STYLEGUIDE.md) | Code style, naming conventions, commit conventions, CSS rules, and OCP plugin constraints |
| [Testing](docs/TESTING.md) | TDD approach, test layers, mock strategy, and file conventions |
| [PDF Transcriber Demo](demo/pdf-transcriber/README.md) | Demo function: upload a PDF, get an AI transcript. [Console walkthrough](demo/pdf-transcriber/STEPS.md) with screenshots |

### Templates

| Template | Description |
|----------|-------------|
| [PR Template](.github/pull_request_template.md) | Pull request description format |
| [Jira Epic](docs/templates/jira-epic-template.md) | Template for creating Jira epics |
| [Jira Story & Spike](docs/templates/jira-story-spike-template.md) | Template for creating Jira stories and spikes |
| [Jira Bug](docs/templates/jira-bug-template.md) | Template for filing Jira bugs |
| [Retrospective](docs/templates/retro-template.md) | Template for retrospective entries |

### Slash Commands

| Command | Description |
|---------|-------------|
| `/begin` | Start a session, orient, and pick work |
| `/commit` | Create a git commit |
| `/create-pr` | Run pre-checks, review, and create a PR |
| `/e2e` | Scaffold and debug Playwright e2e tests |
| `/scrutinise` | Critically review your own output |

### ChatOps

PRs merge via Prow when they have both `approved` and `lgtm` labels.

| Command | What it does |
|---------|--------------|
| `/lgtm` | Approve for merge (or use GitHub review approval) |
| `/approve` | OWNERS approval |
| `/hold` | Block merge |
| `/retest` | Re-run failed CI jobs |
| `/test e2e-aws` | Run e2e CI job |

[All available commands](https://go.k8s.io/bot-commands?repo=openshift%2Ffaas-console-plugin) for this repo.

## Deployment on cluster

### Prerequisites

- [oc](https://console.redhat.com/openshift/downloads) CLI
- An [OpenShift 4.22+ cluster](https://console.redhat.com/openshift/create)
- Github [*Personal Access Token*](https://github.com/settings/personal-access-tokens) with *administration*, *content*, *secret*, *variables* and *workflow* write permissions and *actions* read permission in all repositories

### Quick Install (via Operator)

Installs OpenShift Serverless, Knative Serving, and the Functions operator (which deploys the console plugin). The operator catalog always contains the latest console plugin build, kept current automatically by Konflux.

```shell
# 1. Install the operators
oc apply -f https://raw.githubusercontent.com/openshift/faas-console-plugin/master/install.yaml

# 2. Wait for the Serverless operator CRDs to be established
until oc wait --for=condition=Established crd/knativeservings.operator.knative.dev --timeout=10s 2>/dev/null; do
  echo "Waiting for knativeservings CRD..."; sleep 10
done

# 3. Install Knative Serving
oc apply -f - <<EOF
apiVersion: operator.knative.dev/v1beta1
kind: KnativeServing
metadata:
  name: knative-serving
  namespace: knative-serving
spec: {}
EOF

# 4. Enable the console plugin - can also be done through the UI
# Note: the console pod restarts after this - you may be redirected to login, which is expected.
oc patch consoles.operator.openshift.io cluster --type=json \
  --patch='[{"op":"add","path":"/spec/plugins/-","value":"console-functions-plugin"}]'
```

## Development

### Prerequisites

- [Node.js](https://nodejs.org/en/) (v24+)
- [Yarn](https://yarnpkg.com) (v4)
- [Go](https://go.dev/dl/) (v1.26+)
- [Helm](https://helm.sh/docs/intro/install/)
- [oc](https://console.redhat.com/openshift/downloads) CLI
- [Podman](https://podman.io) (v3.2.0+)
- An [OpenShift cluster](https://console.redhat.com/openshift/create)
- Github [*Personal Access Token*](https://github.com/settings/personal-access-tokens) with *administration*, *content*, *variables* and *workflow* write permissions in all repositories
- [gh](https://cli.github.com/) CLI (optional, enables your agent to create/update PRs)
- [fswatch](https://github.com/emcrisostomo/fswatch) (optional, enables Go backend auto-recompile on file changes)
- [Superpowers](https://github.com/obra/superpowers) (optional, enables your coding agents to brainstorm, write plans, use tdd, etc.)
- [Jira CLI](https://github.com/ankitpokhrel/jira-cli/wiki/Installation) (optional, enables your coding agent to read Jira tickets)

### Prepare

Run once after cloning or creating a worktree:

```shell
make prepare # install git hooks and create the .tmp dir required by unit tests
```

### Cluster setup

```shell
oc login ...
make setup-serverless # install Serverless operator + Knative Serving (optional)
```

### Setup

```shell
make dev                          # build + start webpack + console container
make dev-stop                     # stop dev environment
make dev-randomize-ports          # start with random ports (when defaults are in use)
make dev-fake-gh                  # start with fake github server
make dev-allow-version-mismatch   # start even if cluster version differs from plugin target
```

Navigate to <http://localhost:9000> to see the running plugin.

#### OCP version

The plugin targets a specific OCP version declared in `consolePlugin.dependencies["@console/pluginAPI"]` in [package.json](package.json). That value is the single source of truth: the Makefile derives `OCP_VERSION` from it automatically to select the correct console image for local dev.

`@console/pluginAPI` controls which shared modules the console exposes to the plugin via module federation - React, PatternFly, and react-router. The console only loads a plugin whose declared version matches its own, so a mismatch means the plugin will not load at all.

`Mafefile` commands check that your logged-in cluster matches the target version and error on mismatch. For dev commands, `make dev-allow-version-mismatch` downgrades that to a warning when intentional cross-version testing is needed. Deploy commands treat a mismatch as always fatal since the cluster's own console enforces the version contract.

### Testing

```shell
make unit                     # frontend + backend unit tests
make test-e2e                 # Playwright e2e (requires make dev running)
make test-e2e ARGS="--headed" # visible browser
make test-e2e ARGS="--ui"     # interactive UI mode
```

See [docs/TESTING.md](docs/TESTING.md#e2e-tests) for full conventions, helpers, and environment variables.

### Deploy to cluster

To deploy a production-like image to the cluster instead of running locally:

```shell
make deploy-dev # build image, push to internal registry, deploy
```

## i18n

The plugin uses [react-i18next](https://react.i18next.com/) for translations, with
[i18next-cli](https://github.com/i18next/i18next-cli) for string extraction and
TypeScript type generation. The i18n namespace must match the name of the
`ConsolePlugin` resource with the `plugin__` prefix to avoid naming conflicts.
This plugin uses the `plugin__console-functions-plugin` namespace.

You can use the `useTranslation` hook with this namespace as follows:

```tsx
const Header: React.FC = () => {
  const { t } = useTranslation('plugin__console-functions-plugin');
  return <h1>{t('Hello, World!')}</h1>;
};
```

For labels in `console-extensions.json`, you can use the format
`%plugin__console-functions-plugin~My Label%`. Console will replace the value with
the message for the current language from the `plugin__console-functions-plugin`
namespace. For example:

```json
  {
    "type": "console.navigation/section",
    "properties": {
      "id": "functions-section",
      "perspective": "admin",
      "name": "%plugin__console-functions-plugin~Serverless Functions%"
    }
  }
```

Running `make verify` checks i18n freshness and extracts translatable strings
into the JSON files in the `locales` folder. The extraction configuration is in
`i18next.config.ts`.

## Linting

This project adds prettier, eslint, stylelint, and golangci-lint. Linting can
be run with `make lint`.

The stylelint config disallows defining colors since these cause problems with dark
mode. Use [PatternFly semantic tokens](https://www.patternfly.org/tokens/all-patternfly-tokens)
for colors instead.

The stylelint config also disallows naked element selectors like `table` and
`.pf-` or `.co-` prefixed classes. This prevents plugins from accidentally
overwriting default console styles, breaking the layout of existing pages. The
best practice is to prefix your CSS class names with your plugin name to avoid
conflicts. Please don't disable these rules without understanding how they can
break console styles!

## References

- [Console Plugin SDK README](https://github.com/openshift/console/tree/main/frontend/packages/console-dynamic-plugin-sdk)
- [Customization Plugin Example](https://github.com/spadgett/console-customization-plugin)
- [Dynamic Plugin Enhancement Proposal](https://github.com/openshift/enhancements/blob/master/enhancements/console/dynamic-plugins.md)
