PROJECT_DIR := $(shell dirname $(abspath $(lastword $(MAKEFILE_LIST))))
BACKEND_DIR := $(PROJECT_DIR)/backend

# Backend build
TEST_TIMEOUT ?= 120s
CGO_ENABLED ?= 0
GOFIPS140 ?= v1.0.0
LDFLAGS ?= -s -w
BACKEND_BIN ?= $(PROJECT_DIR)/bin/plugin-backend
FAKEGITHUB_BIN ?= $(PROJECT_DIR)/bin/fakegithub
GOLANGCI_LINT_VERSION ?= v2.14.0
GOLANGCI_LINT = go run github.com/golangci/golangci-lint/v2/cmd/golangci-lint@$(GOLANGCI_LINT_VERSION)

# Image
CONTAINER_CMD ?= podman
IMAGE_TAG ?= localhost/faas-console-plugin:latest
PLATFORM ?= linux/amd64

# Cluster
PLUGIN_NAME ?= console-functions-plugin
NAMESPACE ?= console-functions-plugin
IMAGE ?= quay.io/redhat-user-workloads/ocp-serverless-tenant/faas-console-plugin:latest
KUBE_API_SERVER ?= https://api.example.com:6443

# Func binary the generated CI workflows install (the FUNC_BINARY_SOURCE env
# var the backend requires). The binary must be at least as new as the
# knative.dev/func replace pin in backend/go.mod: the backend scaffolds with
# that lib, and the workflow-installed binary must support what the scaffolded
# YAML uses.
# CI source (current default): the "ci" release on Marek's artifact mirror,
# refreshed nightly from the midstream CI image; embeds quay.io references
# because ROSA clusters cannot use IMDS to mirror quay (the "prod" variant has
# registry.redhat.io references). Hosted on a personal repo because GitHub
# Actions cannot be set up on openshift/ repos. Dev, make deploy, and make e2e
# (which deploys via make deploy) all inherit this default.
# PROD source: the released CGW artifact, what the functions-operator CSV
# injects in production. The URL is settled per release; when 2.0.1 ships,
# fill it in and flip the default below in the same PR that pins
# backend/go.mod to the release tag.
FUNC_BINARY_SOURCE_CI ?= https://github.com/maschmid/func-artifacts/releases/download/ci/func-linux-amd64.tar.gz
FUNC_BINARY_SOURCE_PROD ?= https://mirror.openshift.com/pub/cgw/serverless-functions/<version>/func-linux-amd64.tar.gz
export FUNC_BINARY_SOURCE ?= $(FUNC_BINARY_SOURCE_CI)
export FUNC_BINARY_SUBPATH ?= func


# The OCP version to develop and test against. This selects the console image
# for local dev and is used as a reference point for cluster version checks.
# It is a hard compatibility boundary; the plugin supports only this version, 
# declared via @console/pluginAPI in package.json.
export OCP_VERSION ?= $(shell node -p "require('./package.json').consolePlugin.dependencies['@console/pluginAPI'].match(/\d+\.\d+/)[0]")

.PHONY: help install-frontend build-frontend lint-frontend unit-frontend type-check test-e2e verify \
        install-backend build-backend build-fakegithub unit-backend lint-backend fmt-backend \
        image deploy undeploy deploy-dev setup-serverless \
        dev dev-% prepare \
        build lint unit e2e

.DEFAULT_GOAL := help

help: ## Show this help
	@awk 'BEGIN {FS = ":.*##"; printf "\nUsage:\n  make \033[36m<target>\033[0m\n"} \
		/^[a-zA-Z0-9_-]+:.*?##/ { printf "  \033[36m%-24s\033[0m %s\n", $$1, $$2 } \
		/^##@/ { printf "\n\033[1m%s\033[0m\n", substr($$0, 5) } \
	' $(MAKEFILE_LIST)

##@ Development

dev: ## Start dev environment (also: dev-stop, dev-randomize-ports, dev-fake-gh, dev-allow-version-mismatch)
	hack/dev.sh

dev-%:
	hack/dev.sh --$*

prepare: install-frontend ## Prepare workspace (husky hooks + .tmp dir for vitest localStorage)
	yarn prepare

##@ Frontend

# Make compares mtimes: only runs yarn install when yarn.lock is newer than the install state.
# touch is needed because yarn doesn't update .yarn-state.yml when deps are already current.
node_modules/.yarn-state.yml: yarn.lock
	yarn install --immutable
	@touch node_modules/.yarn-state.yml

install-frontend: node_modules/.yarn-state.yml ## Install frontend dependencies (skips if up to date)]

build-frontend: install-frontend ## Build production bundle
	yarn build

lint-frontend: install-frontend ## Run eslint and stylelint
	yarn lint

unit-frontend: install-frontend ## Run Vitest unit tests
	yarn test

watch-unit-frontend: install-frontend ## Watch Vitest unit tests using dot reporter
	yarn test:watch:silent

type-check: ## Run TypeScript compiler check
	yarn type-check

test-e2e: install-frontend ## Run Playwright e2e tests (ARGS="--headed")
	yarn test:e2e $(ARGS)

verify: install-frontend ## Verify i18n freshness and yarn deduplication
# After regenerating, check if locale files in the working tree differ from
# what is staged (index). Uses git-diff (unstaged changes) + ls-files
# (untracked new files). Staged locale files that match yarn i18n output
# produce no diff, so commits with correctly staged locales pass.
	yarn i18n
	@CHANGED="$$(git diff --name-only -- locales)"; \
	UNTRACKED="$$(git ls-files --others --exclude-standard -- locales)"; \
	if [ -n "$$CHANGED" ] || [ -n "$$UNTRACKED" ]; then \
		echo "i18n files are not up to date. Run 'yarn i18n' then stage the locale changes."; \
		if [ -n "$$CHANGED" ]; then git --no-pager diff -- locales; fi; \
		if [ -n "$$UNTRACKED" ]; then echo "Untracked locale files:"; echo "$$UNTRACKED"; fi; \
		exit 1; \
	fi
	@if ! yarn dedupe --strategy highest --check; then \
		echo "Duplicate version resolutions found. Run 'yarn dedupe' and commit the updated yarn.lock."; \
		exit 1; \
	fi

##@ Backend

install-backend: ## Download Go module dependencies
	go -C $(BACKEND_DIR) mod download

build-backend: ## Compile Go binary to bin/
	@mkdir -p $(dir $(BACKEND_BIN))
	CGO_ENABLED=$(CGO_ENABLED) \
	GOFIPS140=$(GOFIPS140) \
	$(if $(GOOS),GOOS=$(GOOS)) \
	$(if $(GOARCH),GOARCH=$(GOARCH)) \
	go -C $(BACKEND_DIR) build -ldflags="$(LDFLAGS)" -o $(BACKEND_BIN) .

build-fakegithub: ## Build fake GitHub server binary
	@mkdir -p $(dir $(FAKEGITHUB_BIN))
	CGO_ENABLED=$(CGO_ENABLED) go -C $(BACKEND_DIR) build -buildvcs=false -o $(FAKEGITHUB_BIN) ./cmd/fakegithub

unit-backend: ## Run Go unit tests
	go -C $(BACKEND_DIR) test ./... -timeout $(TEST_TIMEOUT)

lint-backend: ## Run golangci-lint
	cd $(BACKEND_DIR) && $(GOLANGCI_LINT) run ./...

fmt-backend: ## Auto-fix lint issues (golangci-lint --fix)
	cd $(BACKEND_DIR) && $(GOLANGCI_LINT) run --fix ./...

##@ Image

image: ## Build container image
	$(CONTAINER_CMD) build --platform $(PLATFORM) -t $(IMAGE_TAG) .

##@ Cluster

deploy: ## Deploy plugin to cluster (defaults to quay.io latest image)
	hack/deploy.sh

undeploy: ## Remove plugin from cluster
	helm uninstall $(PLUGIN_NAME) -n $(NAMESPACE)

deploy-dev: ## Build and deploy to cluster (dev)
	hack/deploy-dev.sh

setup-serverless: ## Install Serverless operator and Knative Serving
	hack/setup-serverless.sh

##@ Test Data

seed: ## Seed fakegithub with a function repo (also: seed-cluster, seed-build-*, seed-cleanup, seed-cleanup-all)
	hack/seed-testdata.sh

seed-cluster: ## Seed fakegithub + cluster ksvc
	hack/seed-testdata.sh --cluster

seed-build-%: ## Seed with build status (in_progress, success, failure)
	hack/seed-testdata.sh --build $*

seed-cleanup: ## Delete seeded repo and cluster ksvc
	hack/seed-testdata.sh --cleanup --cluster

seed-cleanup-all: ## Reset all fakegithub repos and delete all func ksvc's
	hack/seed-testdata.sh --cleanup-all

##@ Git

lint-commits: install-frontend ## Lint commit messages (against master or PR base)
  # if we're in CI don't check for upstream/master
	@if [ -z "$${PULL_BASE_SHA:-}" ]; then \
		git rev-parse --verify upstream/master >/dev/null 2>&1 || \
			{ echo "Error: upstream/master not found. Run: git remote add upstream git@github.com:openshift/faas-console-plugin.git && git fetch upstream"; exit 1; }; \
	fi
	yarn commitlint --from $${PULL_BASE_SHA:-$$(git merge-base upstream/master HEAD)} --to HEAD

##@ Aggregate

lint: lint-frontend lint-backend lint-commits ## Lint frontend, backend, and commit messages

unit: unit-frontend unit-backend ## Run all unit tests

e2e: ## Run Prow e2e flow (CI only)
	hack/test-prow-e2e.sh
