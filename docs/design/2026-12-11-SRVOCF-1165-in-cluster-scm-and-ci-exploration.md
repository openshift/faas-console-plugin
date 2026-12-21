# SRVOCF-1165: On-cluster SCM and CI/CD exploration

**Status:** Exploration. CI/CD recommended (C1). SCM narrowed to two finalists whose choice turns on two open questions.

**Date:** 2026-12-11

**Jira:** [SRVOCF-1165](https://redhat.atlassian.net/browse/SRVOCF-1165)

**Related:** SRVOCF-854 (CRD-based function discovery), SRVOCF-857 (Tekton CI support, GA), SRVOCF-979 (replace GitHub repos as source of truth), SRVOCF-1035 (act-based workflow simulation, abandoned), SRVOCF-1110 (SCM credential storage)

---

## TL;DR

**CI/CD recommendation is decided: C1, func tooling in a Kubernetes Job.** On the stated goals, speed and no dependencies, it is the fastest option (one pod, two image pulls, no PVC) and installs no operator, and it covers all four runtimes today through the s2i/buildah split. C5 (OpenShift BuildConfig) is the strongest challenger and loses on two independent counts, runtime coverage and lifecycle ([question 4](#still-open)). C2 remains the documented way back if [question 7](#still-open) rejects the cost below.

**SCM is deliberately not decided.** Two finalists survive: **S3**, bare git repos served over smart HTTP, and **S5**, source trees as OCI artifacts in the internal registry. The choice turns on two levers, [question 3](#still-open) (developer access to the store) and [question 6](#still-open) (registry pruner exposure), with the decision rule in [section 6.2](#62-the-combination-c1-with-the-store-untied).

**What both combinations buy:** no GitHub account, PAT or repo at create time, no exported kubeconfig so the [section 2.4](#24-validating-the-tickets-pain-points-against-the-code) compound credential failures die as a class, and e2e that finally executes a real build and deploy.

**What it costs:** a job image we compose and ship, an SCC of our own rather than Pipelines', the `PipelinesProvider` glue rebuilt in the backend, and a console build path that diverges from the operator's ([question 7](#still-open)). Under S3, a single-replica store workload that is a SPOF for authoring. Under S5, a tag-based versioning model we design and keep correct.

**Status:** seven open questions gate the work ([section 7](#still-open)), and nothing is built until they are answered. The options that lost are summarized in [section 4](#4-part-1-scm-options) and [section 5](#5-part-2-cicd-options), with their full sections in the [companion document](2026-12-11-SRVOCF-1165-option-details.md).

---

## 1. The question

Today a user cannot create a function without a GitHub account, a PAT with the right scopes, and a repo. The goal is an on-cluster default path: open Console, write code, deploy. GitHub becomes opt-in.

Two concerns, to be evaluated separately and in combination:

- **SCM.** Where does function source live, and how is it versioned?
- **CI/CD.** What builds the image and deploys the Function?

This document inventories the current state, recommends a CI/CD option, narrows the SCM options to two finalists whose choice turns on two open questions, presents the resulting candidate combinations, and points at the [work breakdown](2026-12-11-SRVOCF-1165-work-breakdown.md), which enumerates the work required in this repo, in `openshift/functions`, and in `openshift/functions-operator`.

---

## 2. Current state

### 2.1 The create flow

`POST /api/v1/func/create` ([backend/handler/create.go:85-170](../../backend/handler/create.go#L85-L170)) performs ten steps in a fixed order, with deferred rollbacks:

1. `functions.Generate(ScaffoldConfig{...})` scaffolds into a temp dir.
2. `cluster.New(kubeHost, ocpToken, caCert)` builds a client **as the calling console user**, so everything below is bounded by that user's RBAC.
3. `cluster.ProvisionRBAC` creates SA `func-scm`, Role `func-scm-deployer`, a RoleBinding to it, and a RoleBinding to ClusterRole `system:image-builder`.
4. `cl.RequestToken` issues a TokenRequest for `func-scm`, default 7 days ([backend/config/expiry.go:4-5](../../backend/config/expiry.go#L4-L5)).
5. `cluster.GenerateKubeconfig` builds a kubeconfig around that token.
6. `client.InitRepo` creates the GitHub repo, renames the default branch, sets topic `serverless-function`.
7. `client.StoreSecret(..., "KUBECONFIG", kubeconfig)`.
8. `client.StoreVariable(..., "KUBECONFIG_EXPIRE_AT", ...)`.
9. `client.StoreVariable(..., "CLUSTER_ID", ...)`.
10. `client.PushFiles(...)`, which is what triggers the workflow.

The ordering matters: credentials exist before the first push, so the run triggered by that push already has what it needs.

### 2.2 Scaffold and CI generation

`functions.Generate` ([backend/functions/scaffold.go:33-70](../../backend/functions/scaffold.go#L33-L70)) calls `fn.New().Init(...)` with `Template: "http"` and an explicit `Deployer: deployers.Knative`, because the productized `func` binary defaults to the `raw` deployer (SRVOCF-1246/1261). It scaffolds into `os.MkdirTemp`, which matters later: the backend already materializes source to a local directory, which is exactly what func's upload path consumes.

CI is generated by `cigithub.NewWorkflowGenerator` ([backend/functions/ci.go:22-43](../../backend/functions/ci.go#L22-L43)) with `Builder: builders.S2I` hardcoded for all runtimes. Output is `.github/workflows/func-deploy.yaml`, built as Go structs marshalled to YAML, not a text template.

Generated steps: checkout, runtime test step, `azure/k8s-set-context@v4` with `${{ secrets.KUBECONFIG }}`, (registry login, omitted for the internal registry), install func via `functions-dev/action@main` with the productized `binarySource`, then `func deploy` with `FUNC_VERBOSE=true`, `FUNC_BUILDER=s2i`, `FUNC_REGISTRY=${{ vars.REGISTRY_URL }}`.

### 2.3 Status observation and discovery

One SSE stream watches all of a user's repos ([backend/handler/workflow.go:73-172](../../backend/handler/workflow.go#L73-L172)), polling every 3s with ETag caching, re-listing repos every 30s, mapping GitHub statuses onto a four-value contract (`None`, `InProgress`, `Succeeded`, `Failed`) the frontend parses. That contract is worth preserving. Anything replacing Actions can map onto it without touching the frontend.

`GET /api/v1/func/list` finds functions by repo topic, then **excludes repos whose `CLUSTER_ID` variable does not match this cluster** ([backend/handler/list.go:167-177](../../backend/handler/list.go#L167-L177)). So GitHub is currently the registry of functions and a per-repo variable scopes it to a cluster. SRVOCF-979 exists to undo this.

### 2.4 Validating the ticket's pain points against the code

| Pain point | Confirmed by |
|---|---|
| Onboarding friction | `FunctionCreatePage.tsx:55` renders the form only when authenticated, and `owner` is read-only and equals the PAT's GitHub login |
| Auth fragility (PAT) | `credentialTTL` 30d fallback, expiry from the `GitHub-Authentication-Token-Expiration` header |
| Auth fragility (KUBECONFIG) | A 7-day SA token living in a GitHub secret, refreshed **only** inside the console's save path (`refreshKubeconfig`, [backend/handler/files.go:126-193](../../backend/handler/files.go#L126-L193)), and then only when under ~28h remain (lifetime/6, [backend/config/expiry.go:8-15](../../backend/config/expiry.go#L8-L15)). Nothing refreshes it in the background. |
| Auth fragility (rotation needs two) | The refresh writes the new secret through the GitHub API, so a lapsed PAT blocks rotation even when the user does save |
| Pushes outside the console deploy with a stale token | The workflow triggers on `push`, so a `git push`, a web UI edit, a merged PR or a Renovate bump deploys without routing through the backend, and nothing refreshes. Surfaces as a Kubernetes 401 in the Actions log, which never says the console issued the credential or that saving in the console is the fix |
| A recreated namespace is unrecoverable | The token is bound to SA `func-scm`'s UID, not its name, so a same-name namespace does not revive it. `ProvisionRBAC` runs only at create ([create.go:105](../../backend/handler/create.go#L105)), `refreshKubeconfig` returns early while the clock says the token is fresh ([files.go:136-138](../../backend/handler/files.go#L136-L138)), and when it finally runs, `CreateToken` 404s on the missing SA ([cluster/client.go:186-188](../../backend/cluster/client.go#L186-L188)). Repair is `oc` by hand or recreating the function. Same for deleting only the SA |
| Testing burden | `backend/fakegithub/server.go` is 1010 lines over ~25 routes and **never executes a workflow**. Runs are scripted via `POST /_admin/actions/runs`. Build and deploy are not exercised in e2e at all today. |
| Loss of control | `GetFiles` rejects truncated trees, `list.go` parses `func.yaml` defensively, and the create path cannot assume the repo it created still looks the way it left it |

Rows 3 to 5 are one defect, not three: the credential is ours, the trigger is GitHub's, and nothing reconciles them except a console action the user has no reason to take. Moving the build on-cluster removes the whole class ([section 6.2](#62-the-combination-c1-with-the-store-untied)). Keeping Actions as the builder keeps it ([section 6.3](#63-how-github-stays-opt-in)), for every function whose build stays there.

---

## 3. What the platform constrains, and what it does not

Three constraints frame every option below. The plugin has to run on **OCP 4.22 and later**, so any dependency whose support matrix ends earlier is not installable on our targets. The plugin backend must stay **multi-replica**, which is what forces every PVC-backed store option into a dedicated single-replica workload ([section 4](#4-part-1-scm-options), cost baseline). And the function images the product builds must be **Red Hat supportable, which means UBI-based**: that constrains the builder, not the runner, since the base of a built image comes from the builder images. s2i is the only builder covering all four runtimes on UBI, building from Red Hat's s2i builder images. `pack` uses upstream buildpack stacks that are not UBI, and `host` covers go and python only, with output that is not UBI even there: go builds from scratch and python defaults to `python:X.Y-slim` from Docker Hub unless `baseImage` in func.yaml pins a UBI base ([python_builder.go:23-37](https://github.com/openshift/functions/blob/af227cf13bfc/pkg/oci/python_builder.go#L23-L37)). So s2i stays the default, hardcoded accordingly ([backend/functions/ci.go:28](../../backend/functions/ci.go#L28), [section 2.2](#22-scaffold-and-ci-generation)).

### 3.1 How source reaches a build, and what actually needs a git URL

Any on-cluster storage choice has to answer one question: how does the source get from where we keep it into the build. If the build can only clone a git repository, the storage must be a git server. So it matters which parts of the system genuinely require a git URL.

**For Tekton, func supports two source modes, and only one of them involves git:**

```sh
func deploy --remote                     # upload: tar the local directory into the build's PVC
func deploy --remote --source=https://example.com/alice/myfunc.git [--revision=v1.2.0] [--source-dir=sub/path]
```

`PipelinesProvider.Run` ([pipelines_provider.go:197](https://github.com/openshift/functions/blob/main/pkg/pipelines/tekton/pipelines_provider.go), in the `openshift/functions` module this backend builds against) branches on `f.Build.Source.URL == ""`. With no URL it tars `f.Root` into the build's PVC (`sourcesAsTarStream`, applying `.funcignore` and `.gitignore`); with a URL it renders the URL and revision into the PipelineRun as the `gitRepository` and `gitRevision` params, and the Task's `fetch-src` step clones them, guarded by a `when` on `GIT_REPOSITORY` being non-empty so upload mode skips it. The two modes converge after that first step. `f.Root` is just a directory, and the backend already produces exactly such a directory today when it scaffolds into `os.MkdirTemp` ([backend/functions/scaffold.go:34-40](../../backend/functions/scaffold.go#L34-L40)). **So func can already build from non-git storage, with no change to func.**

**What `--remote` actually creates** is an imperative "build and deploy this, now", not the setting up of a standing CI trigger. Created once and reused: a PVC `func-<hash>-<builder>-<upload|git>-pvc`, a dockerconfigjson Secret per function (skipped when the registry credentials have no username), and a Pipeline of the same name (`AlreadyExists` tolerated, Tasks inlined as `taskSpec` so no Task object is ever created). Created per deploy: **one PipelineRun** (`generateName: <pipeline>-run-`) and, in upload mode only, a transient `volume-uploader-*` pod. The flags above reach the cluster as PipelineRun params.

**Nothing on the cluster watches the repository.** No trigger, webhook or polling exists anywhere in this path: a second deploy means a second `func deploy --remote`. So "a change rebuilds the function" is not something we get from Tekton here, and the backend has to invoke func on every save. PipelinesAsCode (C6) is the event-driven alternative, with different prerequisites.

**What runs inside the pipeline.** One Task, `func-s2i`, five steps sharing the `source` workspace. **Deploy is a step inside the pipeline**, not a separate phase afterwards: one PipelineRun covers build and deploy together, which is why watching PipelineRuns ([section 5](#5-part-2-cicd-options)) covers both.

| Step | Image | Does |
|---|---|---|
| `fetch-src` | `git-clone` StepAction, resolved from a Tekton bundle on `ghcr.io` | clones the repository, skipped when `GIT_REPOSITORY` is empty |
| `func-scaffold` | func-utils | `scaffold <path> s2i`, turning function source into an s2i-buildable layout |
| `generate` | the s2i image | runs s2i to emit a `Dockerfile.gen` into an emptyDir |
| `build` | `quay.io/buildah/stable:v1.46.1-immutable` | a shell script: `buildah bud -f /gen-source/Dockerfile.gen`, then `buildah push` |
| `func-deploy` | func-utils | `deploy <path> <image>`, creating or updating the Knative Service |

**Who specifies all this: func does, compiled in.** The Task YAML is `//go:embed task-s2i.yaml.tmpl`, and `getTaskSpec` lifts its `spec` and inlines it into the Pipeline as `taskSpec`. The step images are Go vars settable only at build time via `-ldflags -X` (`FuncUtilImage`, `ScaffoldImage`, `S2IImage`, `BuildahImage`, `GitCloneBundle`, `GitInitImage`); at runtime the only knobs are the PipelineRun params above. **One exception matters to us:** `createAndApplyResource` ([templates.go:462-464](https://github.com/openshift/functions/blob/main/pkg/pipelines/tekton/templates.go)) applies `<projectRoot>/.tekton/pipeline.yaml` *instead of* the embedded template whenever that file exists. That cuts both ways: it is a supported customisation point, so tuning the build (caching, merged images, a host-builder step) need not mean forking func, which softens [G3](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions) and [G4](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions). But in upload mode the `projectRoot` is the directory we materialize from the store, so a `.tekton/pipeline.yaml` placed in a user's function source silently replaces the whole build pipeline. On a store where users can write arbitrary files through the editor, that is an escape hatch to allow or strip deliberately rather than discover, which lands on [O2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator).

**Upload mode needs the source on a real filesystem, not in memory.** `sourcesAsTarStream` walks `f.Root` with `filepath.Walk` against the OS filesystem, only `func.yaml` is synthesized in memory, and `Run` rejects up front a function with neither a source URL nor a root. So **on every upload-mode build, the plugin pod must write the whole function tree to local disk before calling func.** That is ephemeral scratch (an `emptyDir`), not a PVC, and the backend already does exactly this when scaffolding into `os.MkdirTemp`. But it is not free: an ephemeral-storage budget sized for concurrent builds, a temp-directory lifecycle, and the same bytes serialized several times over (stored form, HTTP to the plugin, unpacked to disk, tarred by func, untarred into the build PVC by the uploader pod). Clone mode avoids all of it: with a source URL set, `f.Root` may be empty and func reads `func.yaml` straight from the repository in memory via `NewFunctionFromGit`, so **the plugin never touches the source bytes for a build at all**. On wall-clock the two are roughly even, since upload skips the Tekton bundle resolver and its `ghcr.io` StepAction fetch (one fewer image pull, one fewer egress requirement on disconnected clusters) but spawns the uploader pod instead.

**What this leaves requiring a git URL:**

| | Needs a git URL? |
|---|---|
| func's on-cluster build | No. Upload mode takes a directory. |
| The existing GitHub flow | Only on its own side. GitHub is git, but that constrains nothing about where the console keeps source for other functions. |
| The operator's `Function` CRD | **Yes.** `spec.repository.url` is required, alongside `revision`, `dir` and `authSecretRef`. |

The CRD is therefore the only hard requirement, and it is our own midstream API rather than an external constraint, so changing it is an ask we can make ([O1](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator), in the [work breakdown](2026-12-11-SRVOCF-1165-work-breakdown.md)). Worth knowing what that CRD is for today: the operator watches git-backed functions and re-runs `func deploy --remote` when their middleware goes stale. It is not currently the console's deployment path, so a non-git console function is not broken by it, merely not describable by it until the API grows a second source type.

### 3.2 What func gives us, and what it does not

**`pkg/pipelines/tekton.PipelinesProvider.Run`** creates the objects listed in [section 3.1](#31-how-source-reaches-a-build-and-what-actually-needs-a-git-url). The PVC is RWO at 750Mi by default, tunable via `f.Build.PVCSize` and `f.Build.RemoteStorageClass`, and the five steps share `source-workspace` and `cache-workspace` as subPaths of it, plus an optional `dockerconfig-workspace`. Every step image is an `-ldflags` overridable var, and `DeployerImage`, `ScaffoldImage` and `S2IImage` fall back to `FuncUtilImage` when unset, so three of the five steps run one image.

**Builders and where they run:**

| Builder | Local | On cluster |
|---|---|---|
| `s2i` (`pkg/s2i`) | needs a Docker/Podman daemon | yes, via the buildah Task |
| `pack` (`pkg/buildpacks`) | needs a daemon | yes, via the CNB lifecycle Task |
| `host` (`pkg/oci`) | **daemonless, pure Go** | **no**, rejected by [`validate.go:39-40`](https://github.com/openshift/functions/blob/af227cf13bfc/pkg/pipelines/tekton/validate.go#L39-L40) |

**"Via the buildah Task" means s2i and buildah are peers exchanging a file, not one containing the other**, which is why the on-cluster Task splits `generate` from `build` ([section 3.1](#31-how-source-reaches-a-build-and-what-actually-needs-a-git-url)): s2i's full mode needs a daemon to commit layers, while buildah is daemonless. Locally there is no split. s2i runs in full mode and drives docker or podman directly, and **never buildah** - `Builder.Build` constructs a Docker API client unconditionally when none was injected ([s2i/builder.go:124-133](https://github.com/openshift/functions/blob/af227cf13bfc/pkg/s2i/builder.go#L124-L133)), so with buildah alone in the image it fails with `cannot create docker client: docker/podman API not available`. What rescues the local path is `pkg/docker.NewClient` spawning a temporary `podman system service` on Linux when no socket exists ([docker_client_linux.go:19-60](https://github.com/openshift/functions/blob/af227cf13bfc/pkg/docker/docker_client_linux.go#L19-L60)). So a job image has two shapes: carry podman and keep `func deploy` as the single entry point, or carry buildah and replicate the pipeline's split. They differ on privilege, which [section 5](#5-part-2-cicd-options) takes up.

Two limits worth stating plainly. `pkg/oci/builder.go:37-40` registers exactly two language builders, `go` and `python`, against the four runtimes we expose. And the backend today imports only `pkg/functions`, `pkg/builders`, `pkg/ci/github`, `pkg/deployers`, `pkg/k8s` and `pkg/knative`, nothing from `pkg/pipelines`, `pkg/git`, `pkg/docker`, `pkg/oci`, `pkg/s2i` or `pkg/buildpacks`.

### 3.3 What has to keep working

Whatever we choose has to keep the features the console already has. Those reduce to nine steps, and the skeleton spans both halves of this document: steps 1 to 4 are filled by the SCM options ([section 4](#4-part-1-scm-options)), steps 5 to 9 by the CI options ([section 5](#5-part-2-cicd-options)).

```mermaid
flowchart LR
    FE[Console] -->|1 list| BE[Plugin backend]
    FE -->|2 read tree + file| BE
    FE -->|3 save| BE
    BE -->|4 write| STORE[(Source store)]
    BE -->|5 trigger build| CI[Build]
    STORE -.->|6 source reaches build| CI
    CI -->|7 push image| REG[(Registry)]
    CI -->|8 deploy| KSVC[Knative/KEDA Service]
    CI -.->|9 status| BE
    BE -.->|SSE| FE
```

Today the store is GitHub, the build is GitHub Actions, and **steps 4 and 5 are the same action**: `PushFiles` writes the commit, and the `on: push` trigger starts the build as a side effect. That coupling is the thing most easily lost. Every on-cluster option splits them: the backend writes to the store, then separately invokes the build, because nothing on the cluster watches a repository ([section 3.1](#31-how-source-reaches-a-build-and-what-actually-needs-a-git-url)).

The existing endpoints map onto the steps directly: `GET /api/v1/func/list` is 1, `GET /api/v1/func/{owner}/{name}/files` is 2, `PUT .../files` is 3 to 5, and the SSE watch is 9.

---

## 4. Part 1: SCM options

For each option the question that matters downstream is whether a cluster-side build can clone it, because that is what selects between func's two source modes ([section 3.1](#31-how-source-reaches-a-build-and-what-actually-needs-a-git-url)). It is recorded per option but kept out of the weighing, which is done on store merits ("What matters, and what it eliminates" below). The two finalists carry their full sections here. The other nine are summarized in a few lines each, with their complete sections, diagrams included, in the [companion document](2026-12-11-SRVOCF-1165-option-details.md). The build in each diagram is a generic node: which mechanism runs it is [section 5](#5-part-2-cicd-options)'s decision, not made here.

> [!IMPORTANT] 
> **What the diagrams make concrete, and it is the single most consequential fact in this section.** 
> The plugin Deployment runs two replicas, and an RWO volume is mountable read-write from only one node at a time. Pods *on that node* can share it, so the constraint is not quite absolute, but we will not pin both replicas to one node, since that forfeits the availability the second replica exists for. Taking replicas on different nodes as a requirement, **no PVC can be attached to the plugin pods**. Every PVC-backed option therefore requires a *second backend service of our own*: its own Deployment at one replica, its own container image, its own Service, and it alone mounts the volume. The plugin reaches it over the network. That is a component to build, ship, version, upgrade, monitor, back up and support, and it is the same component whether the bytes on the volume are zips, git objects or a sqlite file.

### S1. Zip file snapshots in a PVC

A new zip per change on a PVC, behind the same single-replica store workload every PVC-backed option needs. No format to design and exactly one write path, but storage grows by the whole tree per save, comparing two versions means unpacking both, and the versioning model (latest-resolution, atomic index updates, pruning) is ours to design and keep correct. Dominated on effort by the git-based options, which inherit versioning free. [Full section](2026-12-11-SRVOCF-1165-option-details.md#s1-zip-file-snapshots-in-a-pvc).

### S2. Git bare repos in a PVC, not served

S3 with the HTTP server switched off: git as the on-disk format, read and written only by the store backend through go-git. Inherits git's versioning free and `git diff` costs nothing, but no build can clone it, so builds are backend-fed, and go-git's locking is invisible to C git's (`flock()` against `<ref>.lock`, plus truncate-then-write refs that a crash can tear), so go-git must be the sole enforced writer. Whether the server is worth running is a CI question, so S2 is folded into the S3 bet and decided with it in [section 6](#6-part-3-the-combination). [Full section](2026-12-11-SRVOCF-1165-option-details.md#s2-git-bare-repos-in-a-pvc-not-served).

### S3. Git bare repos served over HTTP

A single-replica store workload serving the PVC's bare repos over git smart HTTP on a cluster-internal Service, written only by the backend. A cluster-side build can clone it, so there is no bespoke protocol and no upload path.

```mermaid
flowchart LR
  subgraph P["faas-console-plugin Deployment, 2 replicas"]
    R1["replica 1"]
    R2["replica 2"]
  end
  subgraph S["function-git Deployment, 1 replica<br/>off-the-shelf git-http-backend"]
    GS["git smart HTTP"]
  end
  R1 -->|"HTTP"| GS
  R2 -->|"HTTP"| GS
  GS -->|mounts RWO| V[("PVC<br/>bare git repos")]
  R1 -->|trigger| B["Build"]
  B -->|"git clone"| GS
```

**What the plugin does against the store**, since the verbs are not symmetrical:

| Console action | Against the store |
|---|---|
| Create | create the bare repo, push the scaffold as the first commit |
| Open in the editor | fetch into memory and read the tree, the `NewFunctionFromGit` trick: no checkout on disk |
| Save | push a commit, then trigger the build with the Service URL as its source (the mechanism is [section 5](#5-part-2-cicd-options)'s decision) |
| Build | **the build clones, not the plugin** |
| Delete | remove the repo |

**Smart HTTP has no verb for repo create or delete**, so the store needs auto-create-on-first-push or two small management endpoints beside the git routes: the one place a bespoke API survives, two calls rather than a protocol.

**Serving the protocol is a small thing, smaller than "run a git server" sounds.** Three ways. `git http-backend` behind httpd is the git project's own CGI, battle-tested, and adds an httpd. A thin Go handler of our own, on the order of 200 lines, execs the git binary and streams its output, adding no dependency at all. Or go-git's pure-Go transport server, which is less exercised and forfeits C git's lockfile discipline. The first two keep the `git` binary doing the pack and ref work, which is where the discipline lives.

**Upside:** a real git URL. The `Function` CRD is satisfied unchanged, a build can use the clone mode (the build fetches its own source, so the plugin never handles build bytes), and a developer can clone the function with ordinary git tooling, the strongest answer to the CLI-interop question in [section 7](#7-open-questions). The versioning model comes with the format rather than being ours to design, and the server code is off the shelf, with C git's lockfile discipline included.

**What it needs:** a separate single-replica workload with its own PVC and Service. **A sidecar does not survive the deployment:** two plugin replicas cannot share an RWO mount, and the same pod must not serve both UI assets and a stateful API. A git-capable base image (`ubi9-minimal` plus git). A thin wrapper to host the CGI. Repo create and delete, as above. And the network and auth posture, open [question 2](#still-open). Clone mode means the Service is reachable from build pods in arbitrary namespaces, and whether that clone can present a credential at all depends on which mechanism performs it ([section 5](#5-part-2-cicd-options)), so the store may have to admit unauthenticated in-cluster reads. Upload mode means plugin-only reachability, with builds fed by the backend at the cost of plugin scratch space.

**Downside:** we operate a git server, which means smart-HTTP correctness for whatever clients clone it, including the shallow clone a cluster-side build step performs. Each editor load is a fetch into memory rather than a single-file GET, cheap once the plugin caches the clone and takes only the delta, but a whole-repo transfer on a cold replica. The store is a single point of failure for authoring, and a new operand for the operator to ship, reconcile, monitor and back up ([O3](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator)).

### S4. Forgejo or Gitea on cluster

A cluster-internal forge, scoped to one service account with no Route and no end users. Out of the box it supplies a GitHub-shaped REST API (so much of the existing client code survives), a contents API where reading a file is a plain GET, and git smart HTTP so builds clone directly, all on one Deployment with a sqlite backend and a single PVC. Eliminated by the no-unshipped-products criterion: Red Hat ships neither project, Gitea logged 155 advisories between April and October 2026, the two projects have diverged, and neither image starts under `restricted-v2` without UID-pinning and SCC work we would re-validate on every bump. A yes to [question 1](#still-open) re-enters it against S3, where it wins on repo lifecycle. [Full section](2026-12-11-SRVOCF-1165-option-details.md#s4-forgejo-or-gitea-on-cluster).

### S5. OCI artifacts in the internal registry

No store workload and no store PVC. The plugin stays stateless and both replicas write concurrently, because the registry serializes writes against corruption. It does not, however, decide which version is current, so safe concurrent saves are ours to build.

```mermaid
flowchart LR
  BE["faas-console-plugin<br/>2 replicas, stateless"] -->|push / pull source artifact| R[("internal registry<br/>already on the cluster")]
  BE -->|"trigger + upload source"| B["Build"]
  B -->|"push image"| R
```

Push the source tree as an OCI artifact, version by tag. Treat this as POC-gated rather than established: the internal registry does store and serve OCI manifests with arbitrary layer media types, and Red Hat documents ORAS pushing arbitrary artifacts, but neither is a product-support statement for holding source trees there, so the POC has to establish it. Nothing can clone it, so builds are fed by the backend rather than fetching their own source, which works under any CI. If the build should pull the artifact itself, that fetch step belongs to the CI rather than the store, and what it costs varies by mechanism ([section 5](#5-part-2-cicd-options)).

**Upside:** no new infrastructure, in the sense that today's create flow already requires a working integrated registry. That is a prerequisite rather than a platform guarantee, since on bare-metal installs the registry has to be enabled and given storage before it runs, and requiring it to hold source is a larger ask than requiring it to hold images. Writes are serialized against corruption, so the plugin stays stateless with both replicas writing, though serialization is not the same as safe concurrent saves (below).

**What it needs:** a versioning model on top of tags, ours to design, with no diff or history coming free. Then artifact push and pull in the backend, and a retention story bounded by the fact that the pruner is a cluster-wide admin setting with no per-namespace exemption ([question 6](#still-open)). A fetch step is needed if the build should pull its own source, at a cost that depends on the mechanism ([section 5](#5-part-2-cicd-options)), with backend-fed builds as the alternative. And the `Function` CRD needs a non-git source type ([O1](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator)), plus [G5](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions) if CLI interop matters.

**Downside:** the registry serializes writes but offers no compare-and-swap on "which version is current", so two editors saving from the same base both succeed and the later tag silently wins. S3 gets that check free from a compare-and-swap ref update, which is the sharpest functional difference between the two finalists. Beyond that, every save is an opaque whole-tree snapshot: no diff or history beyond a tag list, so "what changed" has no cheap answer, which is what the skip-the-build lever in [section 5](#5-part-2-cicd-options) depends on. The registry deduplicates identical layers only, so storage grows by the full tree on every save, each version a new blob with no delta compression across versions, and the blobs count against image quota. Image [pruning](https://docs.openshift.com/container-platform/4.19/registry/pruning-images.html) is tuned for images, and a pruner garbage-collecting a user's only copy of their code is a bad failure mode.

### S6. Incremental diff snapshots in a PVC, served from memory

Working tree in memory (go-billy memfs), deltas persisted on the volume. The fastest read and write of any option by a wide margin, but the delta chain (format, compaction, crash consistency, recovery, replay on startup) is a version control system we would design and keep correct, where a bug can destroy a user's only copy of their code. Eliminated on that criterion. [Full section](2026-12-11-SRVOCF-1165-option-details.md#s6-incremental-diff-snapshots-in-a-pvc-served-from-memory).

### S7. SQLite in a PVC

The snapshot model with sqlite as the engine: every function's snapshots, index and metadata in one transactional file behind the same single-replica store workload. Transactional writes and one easy-to-back-up file, but sqlite is a storage engine, not a versioning model, so latest-resolution, history and pruning are still ours to design, and storage grows by the whole tree per save with no delta or compression. Dominated on effort, same bill as S1. [Full section](2026-12-11-SRVOCF-1165-option-details.md#s7-sqlite-in-a-pvc).

### S8. Kubernetes-native: source in a CR or ConfigMap

Discovery and source become one API object. A CR with `spec.files[]` can model a tree faithfully, but a ConfigMap cannot, since its keys cannot be paths. Ruled out on mechanics rather than size: a whole scaffold is 5.4KB to 45KB against the 1MiB object ceiling, but etcd retains no prior versions (versioning means one object per save) and a store whose growth competes with the cluster's own state in a shared 8.6GB backend quota fails the cluster rather than the user. We will not keep user content in etcd. [Full section](2026-12-11-SRVOCF-1165-option-details.md#s8-kubernetes-native-source-in-a-cr-or-configmap).

### S9. GitLab CE on cluster

A full forge: a Rails application with Postgres, Redis, Sidekiq and Gitaly to operate, cluster-scopable exactly as S4 is so the end-user login is avoidable. Complete capability out of the box, four backing services to run and upgrade. Eliminated by the no-unshipped-products criterion, and stays dead at any answer to [question 1](#still-open). [Full section](2026-12-11-SRVOCF-1165-option-details.md#s9-gitlab-ce-on-cluster).

### S10. Snapshots in ODF object storage

A substrate swap rather than a format: an `ObjectBucketClaim` removes the RWO constraint outright, so both plugin replicas read and write concurrently with no store workload and no volume of ours to manage. But S5 reaches the same properties free using the internal registry, and ODF is an extra operator with a real node and disk footprint every functions cluster would carry, plus a snapshot versioning model ours to design (NooBaa's S3 versioning is only a partial assist). Eliminated on the no-new-operator criterion. [Full section](2026-12-11-SRVOCF-1165-option-details.md#s10-snapshots-in-odf-object-storage).

### S11. Tangled on cluster

A knot, the lightest forge-shaped server: a single Rust binary serving git over SSH and HTTP, git as the only store, no database. A real git URL, so the CRD is satisfiable as-is, but the API surface is AT Protocol-shaped (XRPC verbs, DID-based service auth) so none of the existing `scm.Client` code survives, and supportability bites hardest of all the third-party options: a small core team, a server mid-migration from Go to Rust, no advisory process. Eliminated, stays dead at any answer to [question 1](#still-open). [Full section](2026-12-11-SRVOCF-1165-option-details.md#s11-tangled-on-cluster).

### How each option fills it

The columns are the skeleton's steps ([section 3.3](#33-what-has-to-keep-working)): 1 to 4 map directly, and the last column states a capability rather than a mechanism - whether a build can fetch its own source, or whether the backend must deliver it. Which CI exercises that capability, and what delivery costs, is [section 5](#5-part-2-cicd-options)'s decision. Each option's section attributes those costs where they apply, and [section 6.1](#61-how-source-reaches-the-job) checks the pairings.

**What the 1 List column is answering.** Today GitHub plays registry-of-record ("what functions exist") and `func list` plays runtime state ("what is deployed here"), unioned by the handler and deduplicated by the `(namespace, name)` parsed from each repo's `func.yaml` ([backend/handler/list.go:102-116](../../backend/handler/list.go#L102-L116)). The registry role cannot move to the Knative service, because deployment is a consequence of a function rather than the function itself: a function that failed its first build or lost its service must stay listed and editable. So every option needs something that answers "what exists", which is what this column records, and the cluster list survives only as status enrichment, never as the registry. Per-user visibility is the plugin's job on top ([P11](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo)), and the `Function` CR takes over as the index when SRVOCF-854 lands after this work.

| | 1 List | 2 Editor read | 3-4 Save | Can a build fetch its own source? |
|---|---|---|---|---|
| *today, GitHub* | *repo topic search* | *Git tree and blob API* | *blob, tree, commit, ref* | *yes - the Actions runner clones* |
| **S1** zip | index file in the PVC | unzip newest snapshot | write a new zip | no - backend-fed only |
| **S2** git, unserved | enumerate bare repos | go-git tree read in the store, behind the API | commit, compare-and-swap ref | no - backend-fed only (the repos are not served) |
| **S3** git, served | enumerate bare repos | go-git fetch over HTTP, in the plugin | commit, compare-and-swap ref | yes - clone over HTTP, or backend-fed |
| **S4** Gitea | Gitea API (GitHub-shaped) | contents API | commit via API | yes - clone over HTTP, or backend-fed |
| **S5** OCI | registry tag listing | pull and untar the artifact | push a new tag | no - backend-fed only (a fetch step could add artifact pull) |
| **S6** memfs + diffs | in-memory index | serve from the in-memory working tree | append a delta | no - backend-fed only |
| **S7** sqlite | `SELECT` | `SELECT` | `INSERT` in a transaction | no - backend-fed only |
| **S8** CR / ConfigMap | `kubectl list` | read the object | update the object | no - backend-fed only |
| **S9** GitLab | GitLab API | files API | commits API | yes - clone over HTTP, or backend-fed |
| **S10** object storage | bucket listing or an index object | GET the newest object | PUT a new object | no - backend-fed only (a fetch step could add artifact pull) |
| **S11** Tangled | `listRepos` XRPC | `getTree` and `getBlob` XRPC verbs | git push | yes - clone over SSH or HTTP, or backend-fed |


### Pain point coverage

Most of the ticket's pain points are settled by the **CI** choice rather than the SCM choice, which is worth seeing plainly before comparing stores:

| Pain point ([section 2.4](#24-validating-the-tickets-pain-points-against-the-code)) | Fixed by building on-cluster | Fixed by moving source on-cluster |
|---|---|---|
| Onboarding friction | 🟡 partly | ✅ **yes**, the account and PAT requirement belong to the store |
| PAT fragility | ❌ no | ✅ **yes** |
| KUBECONFIG expiry | ✅ **yes**, no exported credential exists | ❌ no |
| Rotation needs two live credentials | ✅ **yes** | ❌ no |
| Push outside the console deploys stale | ✅ **yes** | ✅ **yes**, either alone is sufficient |
| Recreated namespace unrecoverable | ✅ **yes**, identity is resolved per build | ❌ no |
| Testing burden | ✅ **yes**, builds actually execute | ✅ **yes**, no external dependency |
| Loss of control | ❌ no | 🟡 **partly**, and only if the store has one write path (see below) |

So the CI choice carries four of the eight on its own, the SCM choice carries three, and only two are covered by either. **Neither lever alone fixes the set**, which is the argument for treating this as one decision with two halves rather than two independent choices.

**What "loss of control" actually resolves to**, since the table scores it only partly fixed. What goes entirely is the object surface, because those objects stop existing: no repo to delete, no branch to rename, no topic to remove, no workflow file to edit, no Actions secret to rotate, no truncated trees to reject, which is most of the defensive code in `list.go` and `GetFiles` today. What becomes preventable rather than detectable is bad file content, since a user can still type invalid YAML into `func.yaml` in the console editor. One admitted write path can validate and reject before storing (under S3 a pre-receive hook), which is a feature we would write, not something the store gives us. And a user remains free to write a function that does not work, which is not a bug class to close. So the honest claim is narrower than "the backend owns every byte": the ways a function can break without the console doing it drop to the ones we choose to allow through our own validation.

### Side by side, against the ticket's criteria

Scale: 🟢 good, 🟡 acceptable, 🔴 poor. "git-addressable" records whether a cluster-side build can clone it, and identically whether the operator's middleware-staleness reconciliation can fetch it ([section 3.1](#31-how-source-reaches-a-build-and-what-actually-needs-a-git-url), [O2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator)).

| | Infra weight | Testability | UX / onboarding | DX / iteration | git-addressable |
|---|---|---|---|---|---|
| *today, GitHub* | *🟢 nothing on cluster* | *🔴 no real build in e2e* | *🔴 account, PAT, repo* | *🟡 a tree call plus a blob call per file as `GetFiles` implements it, over the internet under PAT rate limits* | *✅ yes* |
| **S1** zip | 🟡 store workload + PVC | 🟢 | 🟢 | 🟢 | ❌ no |
| **S2** git, unserved | 🟡 store workload + PVC | 🟢 | 🟢 | 🟢 | ❌ no |
| **S3** git, served | 🟡 store workload + PVC | 🟢 | 🟢 | 🟢 one fetch per editor load, a delta once the clone is cached | ✅ yes |
| **S4** Gitea, internal only | 🟡 same pod count as S3, but unshipped by RH | 🟢 self-contained | 🟢 users never see it | 🟢 one archive request, or the contents API per file, in-cluster and unmetered | ✅ yes |
| **S5** OCI | 🟢 registry already exists, no workload | 🟡 pruning risk | 🟢 | 🟡 full-artifact pull per editor load | ❌ no |
| **S6** memfs + diffs | 🟡 store workload + PVC | 🟢 | 🟢 | 🟢 fastest | ❌ no |
| **S7** sqlite | 🟡 store workload + PVC | 🟢 | 🟢 | 🟢 | ❌ no |
| **S9** GitLab | 🔴 Postgres, Redis, Sidekiq, Gitaly | 🟡 full stack to stand up in e2e | 🟢 users never see it | 🟢 one archive request, or the files API per file, in-cluster and unmetered | ✅ yes |
| **S10** object storage | 🟡 needs ODF, but no workload | 🟢 | 🟢 | 🟢 | ❌ no |
| **S11** Tangled knot | 🟡 store workload + PVC, unshipped by RH | 🟢 | 🟢 | 🟢 `getTree` and `getBlob`, in-cluster and unmetered | ✅ yes |

S8 does not appear in the table because it is already ruled out, on mechanics rather than preference: etcd retains no prior versions, and a store whose growth competes with the cluster's own state in a shared 8.6GB quota fails the cluster rather than the user.

### What matters, and what it eliminates

Start from what is important to us rather than from the options, and apply what we cannot permit before weighing anything.

**What is important:**

- **Effort**, in three parts: what we build (code, formats, APIs), what we operate (workloads, volumes, upgrades, backups), and what correctness we own (versioning, pruning, crash recovery). The last is the most expensive kind, because it is design work that never stops being ours.
- **Speed.** Store operations are seconds against builds of minutes, and none of [section 2.4](#24-validating-the-tickets-pain-points-against-the-code)'s pain points is a store-latency complaint, so speed eliminates nothing here by itself. The latency that hurts is the build's, which is [section 5](#5-part-2-cicd-options)'s to fix.
- **Question answers.** Several eliminations below, and the final untie, are functions of the open questions ([section 7](#7-open-questions)), so each records which answer moves it rather than pretending the questions are settled.

**Criteria we cannot permit:**

| Criterion | Eliminates | What would revive it |
|---|---|---|
| No dependency on a product Red Hat does not ship | **S4** (Gitea/Forgejo), **S9** (GitLab), **S11** (Tangled) | [Question 1](#still-open), and only for S4: if we can own a forge's CVE stream in a supported product, S4 re-enters and [section 6](#6-part-3-the-combination)'s untie is re-run against it. S9 stays dead regardless, on four backing services to run and upgrade. S11 stays dead on supportability rather than shape: a small core team, a server mid-migration from Go to Rust carrying a do-not-use-`latest` warning, and no advisory process at all. Its ATProto-shaped API would also cost a client we write, though S3 and S5 need one too |
| No new operator | **S10** (ODF) | Nothing. S5 already delivers S10's entire upside (no RWO constraint, no store workload, no volume of ours, both replicas writing concurrently) using a registry the create flow hardcodes, so the ODF footprint buys a different API over a property we have free |
| We will not keep user content in etcd | **S8** | Nothing. Size is not the obstacle - a whole scaffold is 5 to 45KB against a 1MiB ceiling - but etcd keeps no prior versions, and a per-version object in a replicated consensus store sharing one cluster-wide 8.6GB quota fails the cluster rather than the user |
| We will not build our own version control system | **S6** | Nothing, as long as "the team designs and maintains a version control system" fails review. S6 would have us invent the hard parts (delta format, compaction, crash recovery), where a bug can destroy a user's only copy of their code. If edit speed ever becomes the top priority, it can be revisited later as a speed layer on whichever store wins |

That halves the field before anything is weighed: **S1, S2, S3, S5 and S7 survive**.

### The replica constraint, restated as the cost baseline

The plugin backend must stay multi-replica across nodes, RWX is ruled out on cost, and an RWO volume mounts read-write from one node at a time, so no PVC can be attached to the plugin pods. Independently of access modes, every surviving volume format needs a single writer anyway: go-git's locking does not interoperate with C git's (S2, [detail in the companion](2026-12-11-SRVOCF-1165-option-details.md#s2-git-bare-repos-in-a-pvc-not-served)), and sqlite does not tolerate concurrent writers over a network filesystem. So every PVC-backed option lands in the same place: a dedicated single-replica store workload with its own Deployment, PVC and Service, which we build, ship, version, upgrade, monitor, back up and support.

That this store is then a single point of failure for create and edit is settled, not open ([section 7](#settled)): accepted for tech preview, revisited at GA, with the blast radius bounded to authoring (running functions keep serving, the list page still reads cluster state from the API server, and a failed save is retryable rather than lossy as long as the tab stays open, because the editor holds the whole tree client-side).

The consequence for the survivors: **S1, S2, S3 and S7 pay an identical infrastructure bill**, so effort discriminates on what is left, the versioning model. S2 and S3 inherit git's: history, diff, rollback, delta compression and pruning, solved in a format nobody here has to keep correct. S1 and S7 own theirs: latest-resolution, atomic index updates, retention. The same bill plus that design problem is a strict loss, so **S1 and S7 are dominated on effort**.

S2 is not dominated. It is S3 with the server switched off. Whether the server is worth running is a CI question (does the build fetch source from the store, or is it delivered?), so S2 is folded into the S3 bet and decided with it in [section 6](#6-part-3-the-combination).

### The two finalists

What survives is a genuine two-way.

**S3, the git bet.** One single-replica store workload serving the bare repos over git smart HTTP, with S2 as its unserved shape.

- *What it buys:* a versioning model we do not maintain, C git's lockfile discipline on ref updates because real C git runs server-side, and a real git URL, which satisfies the `Function` CRD unchanged and dissolves [O1](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator). That last is verified in every spelling the CRD might carry, from the short Service name through `.svc.cluster.local`, with and without a revision.
- *What it costs:* the store workload, the one new operand in the product, a SPOF for authoring ([settled acceptable for tech preview](#settled)), and the network-posture question that [section 6](#6-part-3-the-combination) inherits rather than decides here.

**S5, the registry bet.** No store workload at all: source trees pushed as OCI artifacts to the internal registry, versioned by tag, with an ImageStream per function as the namespaced, RBAC-enforceable index.

- *What it buys:* no new infrastructure, because today's create flow already requires a working integrated registry. That is a deployment prerequisite rather than a platform guarantee, and requiring the registry to hold source is a larger ask than requiring it to hold images. Writes are serialized against corruption, so the plugin stays stateless with both replicas writing, and there is no SPOF.
- *What it costs:* the tag-based versioning model is ours to design and keep correct, [O1](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator) returns as in-team work, "what changed" becomes a backend comparison, and every save is a whole-tree layer counting against image quota. The editor read is one pull and an untar, cacheable per function, but a save invalidates the whole artifact, so the next read re-transfers the tree where S3 would send a delta.
- *What it cannot have:* a retention policy of its own, because `ImagePruner` is a cluster-scoped singleton with no namespace or repository exemption. Unique immutable tags survive its defaults (three revisions per tag, and a 60-minute age threshold) and are the entire defence. Setting `keepTagRevisions=0` removes that floor, after which versions become eligible once they also pass the age and active-reference checks, so the exact behaviour for source artifacts behind an ImageStream needs verifying on 4.22 rather than assuming total loss. That residual risk is [question 6](#still-open), and A carries no equivalent, since a PVC the operator owns is not subject to cluster-wide reclamation.

### The untie, and its levers

Which bet wins is not decided here, because it is CI-conditioned: part of each bet's value depends on how builds are fed, which is [section 5](#5-part-2-cicd-options)'s decision, and the connecting chapter ([section 6](#6-part-3-the-combination)) weighs both finalists against the CI that wins. The decision rule, so that answering the questions is all that remains:

| Lever | Answer | Outcome |
|---|---|---|
| [Question 3](#still-open), developer access | git-native (a Route with per-user auth on the store) | S3: a function a developer clones with ordinary git tooling is an answer no other option has |
| [Question 3](#still-open), developer access | func-brokered (`func pull`/`func push` through the plugin's API) | S5's biggest objection dissolves, since nothing but the plugin ever needs to read the store |
| [Question 3](#still-open), developer access | none for now: the console is the only interface | Same outcome as func-brokered, and less work: [G5](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions) and [P2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo) drop out of scope entirely. S3's developer-clone advantage buys nothing today, though it stays a Route away if access is wanted later |
| [Question 6](#still-open), pruner exposure | unacceptable | S5 is out, and the fall-through is S3 |
| [Question 1](#still-open) | yes | S4 re-enters, weighed against S3 only: same PVC cost, a real repo-lifecycle API where S3 has no verb at all, and a contents API that saves code rather than round trips |

Everything above the levers is stable. The eliminations, the cost baseline and the finalist descriptions survive any answer, so finishing the decision is a matter of answering the questions, not re-deriving the chapter.

---

## 5. Part 2: CI/CD options

These options fill steps 5 to 9 of the skeleton ([section 3.3](#33-what-has-to-keep-working)): trigger the build, get source into it, push the image, deploy, report status. C1 and C5, the recommendation and its challenger, carry their full sections here. The other five are summarized in a few lines each, with their complete sections in the [companion document](2026-12-11-SRVOCF-1165-option-details.md). Step 9 has enough machinery behind it that it gets its own section below ("Status observation across the options").

### C1. func tooling in a Kubernetes Job

```mermaid
flowchart LR
  BE["faas-console-plugin<br/>creates one Job per build,<br/>owns retries and cleanup"] -->|create| J["Build Job<br/>scaffold → s2i-generate → buildah bud/push → deploy<br/>one job image, pipelines-scc, no privileged container"]
  STORE[("source store<br/>per [section 4](#4-part-1-scm-options) outcome")] -->|"volume or init fetch,<br/>delivery is ours to build"| J
  J -->|"buildah bud pulls the runtime's<br/>s2i builder image"| SB[("s2i builder images<br/>UBI, mirrored per [O4](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator)")]
  J -->|"buildah push"| R[("internal registry")]
  J -->|deploy| KSVC["Knative/KEDA Service"]
  J -.->|"Pod conditions, oc logs"| BE
```

One Job per build, running the s2i/buildah split over mounted source.

**Upside:** the lightest infrastructure, nothing to install beyond what we ship. `oc logs` is the whole debugging story. One pod, two image pulls (the job image and the runtime's s2i builder), we own retries and cleanup. Fastest iteration of any option.

**What it needs:** an image that exists nowhere today. The pieces exist separately (the productized func binary as a release artifact, `func-utils` as a task-step helper, buildah and the s2i builders as step images), but func's local build drives the builder in-process, so the CLI and the builder must share one image. That image is ours to build ([P12](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo)). What drives the chain inside it is the split, not `func deploy`: `scaffold`, then `s2i-generate` to emit `Dockerfile.gen`, then `buildah bud` and `buildah push`, then the func-utils `deploy` command for the deploy-only last step ([section 3.2](#32-what-func-gives-us-and-what-it-does-not)). All four runtimes build this way. The alternative - podman in the image, `func deploy` as a single entry point - also works, but costs the privileged SCC (below), so the split is the shape to build until [G1](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions) removes the need for it.

**Downside:** s2i is our default builder and stays so ([section 3](#3-what-the-platform-constrains-and-what-it-does-not): UBI supportability is a product requirement, only s2i satisfies it across all four runtimes, and the runner is irrelevant to the output's base). Concretely for C1: func's *local* s2i and pack builders both require a container daemon, which a plain Job lacks, so the Job runs the split and carries buildah. That costs a composed job image and a five-step chain we keep in step with func's embedded template, which is the "the build definition is ours outright" cost stated plainly.

**On the SCC, and this is a hole in C1's "installs nothing".** The split was measured under `pipelines-scc` (root in the container, `SETFCAP`, `allowPrivilegedContainer: false`), the same SCC the buildah step under C2 uses. Build, push and deploy complete there with no privileged container, so compliance-profiled clusters are not excluded. But **`pipelines-scc` is a resource OpenShift Pipelines ships**, so relying on it would make C1 depend on the operator the recommendation exists to avoid, and Red Hat's own guidance is to define a custom SCC and service account for Pipelines workloads rather than reuse it. C1 therefore has to **ship an equivalent SCC of its own** ([P9](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo)) and be tested on a supported cluster with Pipelines absent. Until that test exists, the no-dependency claim is unproven rather than established. Only the podman single-entry-point variant needs `privileged`: podman fails under `restricted-v2` (`cannot clone: Operation not permitted`) and under `pipelines-scc` (`cannot write uid_map: operation not permitted`), because it wants its own user namespace. The structural escapes remain: [G2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions)'s `host` builder needs no SCC at all, and rootless buildah via `hostUsers: false` (upstream Shipwright 0.22.0) depends on per-OCP kernel and CRI-O support. The `host` builder remains a fast path gated on [G2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions), never a candidate default.

What C1 buys in latency is concrete, and the [section 5](#5-part-2-cicd-options) levers land here as plain image work. One pod pulls two images, the job image and the runtime's s2i builder, so the cold-pull cost [G4](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions) described shrinks from up to four to two. No volume is provisioned before any step runs, since the Job's scratch is an `emptyDir` and no per-function build PVC exists. And the job image doubles as the cache carrier for lever 2, where warm caches baked in are a release-pipeline artifact ([P12](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo)) rather than a per-build cost.

### C2. Tekton, via func's own `--remote`

Let func create the Pipeline and PipelineRun by invoking `func deploy --remote` ([section 3.1](#31-how-source-reaches-a-build-and-what-actually-needs-a-git-url)), as a library call or by shelling out to the binary the way the operator does. We write no Tekton YAML, it is the mechanism the operator already drives, it covers all four runtimes, both source modes work so it is indifferent to the [section 4](#4-part-1-scm-options) outcome, and status maps onto the SSE contract by watching PipelineRun conditions. It costs OpenShift Pipelines as a hard dependency the product does not declare, about 80s per node deploy against roughly 30 under C1 (preliminary, single warm-cache runs, but the gap looks structural: four images materialise before user code compiles, and a 750Mi RWO PVC is provisioned per function per builder before any step runs). It stays alive as the documented way back if [question 7](#still-open) rejects the divergence from the operator's build path. [Full section](2026-12-11-SRVOCF-1165-option-details.md#c2-tekton-via-funcs-own---remote).

### C3. Shipwright for builds, func for deploy

A supported Red Hat product, rootless, with S2I and Buildah strategies covering all four runtimes and UBI-based output. But it needs two operators OCP does not install by default (the Builds CSV declares no `required` CRDs, so the Pipelines prerequisite surfaces at the first BuildRun), its strategies build source as-is so func's scaffolding would be ours to reproduce, and its contract ends at the image, so build and deploy split across two mechanisms. [Full section](2026-12-11-SRVOCF-1165-option-details.md#c3-shipwright-for-builds-func-for-deploy).

### C4. Gitea or Forgejo Actions

The existing generated workflow runs unchanged on an in-cluster runner, so e2e executes a real build against the real workflow definition, which answers the testability pain point directly. But it requires S4 as the store (under either finalist there is no repo to hold a workflow file and no Actions-shaped API to trigger), it needs runners with registration tokens and registry and API reach, and it preserves the kubeconfig-in-a-secret pattern this ticket exists to remove. Parked behind [question 1](#still-open) with S4. [Full section](2026-12-11-SRVOCF-1165-option-details.md#c4-gitea-or-forgejo-actions).

### C5. OpenShift BuildConfig + func deploy

```mermaid
flowchart LR
  BE["faas-console-plugin<br/>tar of the stored version"] -->|"oc start-build --from-dir<br/>(tar upload, matches an opaque store)"| BC["BuildConfig<br/>core OCP, no operator"]
  BC -->|"s2i build: node and quarkus work untouched,<br/>python and go need func's scaffolding"| R[("internal registry")]
  BE -->|"func deploy --image=<ref> --build=false<br/>(deploy-only, the image is already built)"| KSVC["Knative/KEDA Service"]
```

**Upside:** genuinely zero extra operators, and the lightest ownership of any option. `build.openshift.io` is core OCP, not deprecated, still documented through 4.22, and `oc start-build --from-dir` takes a tar upload, which matches an opaque store perfectly. It is also the only option that appears to need **no image and no SCC of ours**, since the build runs in OpenShift's own builder pod under the `builder` ServiceAccount. **That premise is unverified and worth checking before it counts as an advantage:** the service-account docs give `builder` the `system:image-builder` role but attach the `privileged` SCC to `build-controller`, so which SCC actually admits a Source build pod on 4.22 has to be confirmed on a cluster rather than inferred. Where C1 asks us to compose a job image and grant it an SCC in each user namespace, C5 asks for neither. Its Source strategy builds what func scaffolds with no staging work from us, and for node and quarkus that is enough, since the image comes out UBI-based and serves. The other two runtimes are where it breaks, below.

**What it needs:** nothing installed. Build and deploy are separate, so `func deploy` runs once the image lands.

**Downside, and it is the decisive one:** the two runtimes where func does s2i scaffolding, **python and go**, do not work. Their scaffolding writes a generated project under `.func/build` whose manifest declares the user's function as a path dependency (`"function @ {root:uri}/f"`), staged by an `assemble` script func supplies. A stock builder knows nothing of that layout, so the build *succeeds* and the image *fails at runtime* - a python function built this way crashes with `don't know how to run your application`, which is a worse failure than a build error because it surfaces after deploy. BuildConfig cannot be pointed at func's script either: `sourceStrategy.scripts` is resolved before the source is staged, so neither `file://.func/build/bin` nor an absolute path into the upload resolves. The ways out are to bake func's assemble into a custom builder image, or to reproduce func's staging in the backend - and the first reintroduces exactly the image-we-own cost that C5's pitch rests on not having.

**And a second downside, independent of the first.** A Shipwright migration path for `build.openshift.io` now exists, in the form of a [Crane migration plug-in shipped in late 2026 and still Developer Preview](https://developers.redhat.com/articles/2026/11/13/migrate-buildconfigs-builds-openshift-crane-plugin). BuildConfig is not deprecated today, but founding a GA product surface on the technology users are being migrated off means inheriting that migration ourselves later and defending the choice at GA review. This is a lifecycle judgment rather than a mechanical constraint, and it is **sufficient on its own** to decline C5: it does not depend on the runtime-coverage problem above, and fixing that problem would not answer it.

### C6. PipelinesAsCode

func's `ConfigurePAC` wires a repo to an existing PAC install and a push rebuilds with nothing of ours in the trigger path: an event, not a call per save. But the store has to be a git provider PAC can receive webhooks from (an opaque store cannot participate at all), the pipeline definition lives in user-editable source by design ([section 3.1](#31-how-source-reaches-a-build-and-what-actually-needs-a-git-url)'s `.tekton/pipeline.yaml` escape hatch becomes load-bearing), and it needs Pipelines plus PAC plus a webhook Route and a provider token per git host. Eliminated on the no-Pipelines goal. [Full section](2026-12-11-SRVOCF-1165-option-details.md#c6-pipelinesascode).

### C7. Build in-process in the plugin backend

`pkg/oci` is daemonless pure Go, so the backend could build and push with no pod at all: the theoretical floor on latency. But it registers only go and python language builders, so node and quarkus error out before any build starts (and quarkus drags a JDK and Maven into the backend image even once [G2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions) lands), its output is not UBI-based by default, failing [section 3](#3-what-the-platform-constrains-and-what-it-does-not)'s supportability constraint, and builds share the pod's CPU and memory with request serving: a pathological build OOMs its pod, and a goroutine shares the cgroup and the OOM boundary, so it buys concurrency, not isolation. Named to mark the edge of the trade space. [Full section](2026-12-11-SRVOCF-1165-option-details.md#c7-build-in-process-in-the-plugin-backend).

### Where build time goes

Build latency is independent of which mechanism runs the build, and the pressure comes from two places. Dependency resolution dominates node, quarkus and python builds (Red Hat's own published figure for adding a Maven cache to a Tekton build was roughly nine minutes down to four), and cold image pulls dominate first builds on a cold node. Scaffolding itself only writes a few files and is not the bottleneck.

Levers, ordered by likely payoff:

| | Lever | Notes |
|---|---|---|
| 1 | **Do not build when nothing needs building** | See below. Cheapest of the lot and hits the common case |
| 2 | Warm dependency caches in the build environment | Largest win for node, quarkus and python, which are dependency-dominated. The cache must be **baked into the build environment's image**, deterministic per runtime and func version and therefore an artifact of the release pipeline rather than of the user's build. **Persisting buildah's layer store on a volume is not the way**: it caches only the steps before `COPY upload/src`, so the assemble step that does the dependency work is invalidated on every source change. The saving is the skipped builder-image pull, about 14s to 6s on node, bought at roughly 650MB of `vfs` growth per build with no eviction, since `--storage-driver=vfs` copies rather than overlays |
| 3 | Daemonless host builder | [G2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions). Skips the s2i and buildah machinery entirely. Order-of-magnitude for the runtimes it covers, and it removes the SCC requirement besides. go and python only today |

**On lever 1.** Many console edits are configuration rather than code: an env var, a scale bound, a label. `func deploy` takes `--build=true|false`, and the backend is what invokes the build, so the reliable shape is simply not invoking it: compare the previous stored tree with what the editor posted and, when only run configuration changed, update the Knative Service directly through `pkg/knative`. Minutes to seconds on the most common edit. Under the S3 bet the comparison is `git diff`, and under S5 it is a manifest comparison in the backend. Either way it is a backend-side check, which is the one place a store's diff capability pays into build speed ([section 6](#6-part-3-the-combination)).

### Status observation across the options

Build status is working functionality today (SRVOCF-1038) and it is wired to GitHub Actions specifically, so it deserves treating as a discriminator rather than as a detail. What has to survive any change:

- the four status strings, which are the SSE contract the frontend parses ([backend/scm/client.go:119-131](../../backend/scm/client.go#L119-L131))
- a click-through on failure, today the GitHub Actions run URL ([FunctionTable.tsx:148-157](../../src/pages/function-list/components/FunctionTable.tsx#L148-L157))
- per-function keying, today `owner/repo`
- the resilience behaviours: 15s heartbeat, carry-forward of last-known status on a per-repo error, dedup before emitting

| Option | Status source | Existing watcher |
|---|---|---|
| C1 Job | Job and Pod conditions | rewritten, simpler |
| C2 func/Tekton | PipelineRun conditions | rewritten, and simplified from polling to watching |
| C4 Gitea Actions | Gitea Actions runs API | **largely reusable**, since the API is GitHub-shaped |

Whichever Kubernetes object the build creates, four things change:

**Keying is ours and free.** The object can carry `function.knative.dev/name`, the label the frontend already selects ksvc and Deployment on ([src/common/types.ts:7](../../src/common/types.ts#L7)): we set it on Jobs because we write the spec, and under C2 func's `LabelsMap` already sets it on PipelineRuns. Build status and runtime status key off one selector instead of today's split between `owner/repo` and a label.

**Polling becomes watching.** Today: one GitHub call per repo every 3s, ETag-cached to stay under rate limits, with the repo list refreshed every 30s to notice new functions. A Kubernetes informer replaces all of it: a new build arrives as a watch event, and the frontend does not change. The condition mapping is clean per object: a Job's `Complete`/`Failed`/active maps to `Succeeded`/`Failed`/`InProgress`, a PipelineRun's `Succeeded` condition maps Unknown/True/False to `InProgress`/`Succeeded`/`Failed`, and an absent object is `None`.

**The click-through is a real regression and needs a decision.** A Kubernetes build object has no external URL, Job or PipelineRun alike: deep-link to the console's own views (free, but hands the user out of our UI), reuse the failing pod's logs (func's `getFailedPipelineRunLog` already extracts these for PipelineRuns), or stream logs over SSE. Ignoring it means failures become less diagnosable than they are today. [Question 5](#still-open) stands.

Two consequences that are easy to miss:

- **New RBAC on the caller, and it costs nothing.** The stream polls GitHub with the user's PAT today. Watching the build object as the caller (consistent with `functions/client.go` using `kube.UserConfig`) needs `list` and `watch` on it for that user - `jobs`, or `pipelineruns` once Pipelines is installed. A `view`-only user already holds `get`, `list` and `watch` on all of `jobs`, `pipelineruns`, `taskruns` and `pods/log`, with Pipelines contributing its share through the `rbac.authorization.k8s.io/aggregate-to-view` aggregation. So no role grant of ours is needed, and the `pods/log` entry means the log-based answers to [question 5](#still-open) also work within the caller's own permissions.
- **Cross-namespace shape changes.** One stream covers all of a user's repos today regardless of namespace. Jobs and PipelineRuns are both namespaced, so the watcher needs either a per-namespace informer set driven by the function list, or a cluster-wide label-filtered watch by the backend ServiceAccount, which trades user-bounded RBAC for a privileged watch - an implementation choice recorded in [P5](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo).

Finally, once both build paths exist ([section 6.3](#63-how-github-stays-opt-in)), **both** watchers run concurrently and are merged per function: the Actions poller for GitHub functions built by Actions, the on-cluster watcher for everything else.

### Side by side, against the ticket's criteria

Scale: 🟢 good, 🟡 acceptable, 🔴 poor. "Runtimes" is how many of our four (node, python, go, quarkus) the option can build today.

| | Infra weight | Testability | DX / debugging | Build latency | Runtimes | Who writes the pipeline |
|---|---|---|---|---|---|---|
| *today, GH Actions* | *🟢 nothing on cluster* | *🔴 never runs in e2e* | *🟡 Actions log UI* | *🟡* | *🟢* | *func, generated as YAML* |
| **C1** func tooling in a Job | 🟢 no operator, but an SCC of ours to ship | 🟢 | 🟢 `oc logs` | 🟢 one pod, two pulls | 🟢 all four, via the s2i/buildah split | us, and we maintain it |
| **C2** func `--remote` | 🔴 needs OpenShift Pipelines | 🟡 needs Pipelines in e2e | 🟡 per-step status, no log UI | 🔴 up to 4 cold pulls, PVC per function | 🟢 all four | func, embedded |
| **C3** Shipwright | 🔴 Pipelines **plus** Builds operator, both non-default | 🟡 | 🟡 | 🔴 | 🟢 | Shipwright, plus func for deploy |
| **C4** Gitea Actions | 🔴 requires S4, plus runners | 🟢 runs the real workflow | 🟡 familiar | 🔴 | 🟢 | the existing generated workflow |
| **C5** BuildConfig | 🟢 core OCP, no image or SCC of ours | 🟢 | 🟢 | 🟡 | 🟡 node and quarkus only, python and go need func's scaffolding | OpenShift, plus func for deploy |
| **C6** PipelinesAsCode | 🔴 Pipelines plus PAC plus a webhook | 🔴 needs ingress from the SCM | 🟡 | 🔴 | 🟢 | func, embedded |
| **C7** in the backend pod | 🟢 nothing | 🟢 | 🔴 no isolation | 🟢 fastest | 🔴 go and python only | n/a |

Two things this makes visible that the prose alone did not. C1's runtime coverage is the single biggest constraint on the fastest option, which is why [G2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions) is the highest-leverage func change. And C2 is the only row that requires us to write and maintain no pipeline definition at all, which matters more than it looks given [section 3.1](#31-how-source-reaches-a-build-and-what-actually-needs-a-git-url) showed those definitions are five steps deep with pinned images.

### Recommendation for CI/CD: **C1, func tooling in a Job**

The goals are given rather than derived: **speed, and no dependencies.** They clear the field almost by themselves. C2, C3 and C6 all require OpenShift Pipelines, which the product does not even declare as an OLM dependency today, and C3 wants the Builds operator on top of it. Those are also the slow rows, up to four cold pulls and a PVC per function. C4 requires S4, parked behind [question 1](#still-open), and it preserves the kubeconfig-in-a-secret pattern this ticket exists to remove. C7 cannot build node or quarkus at all and has no isolation besides.

C1 and C5 survive both goals, and C1 wins on three things the table already shows. It is the fastest row, one pod and two image pulls with no PVC to provision. It installs no operator, since the Job, its image, its RBAC and its SCC are ours to ship, though that last one has to be built rather than borrowed from Pipelines and proven on a Pipelines-free cluster. And it covers all four runtimes today through the s2i/buildah split, under the `pipelines-scc` OpenShift Pipelines already ships rather than a privileged container. A fourth is not in the table: the Job spec is ours, so caching, image merging and step tuning are plain work in this repo, where under C2 they meant editing func's embedded template.

What it costs, stated here rather than discovered later: the glue `PipelinesProvider` used to provide (registry secret, source delivery, progress tracking, failure-log extraction), composing and shipping the job image, granting its SCC in each user namespace, and **a console build path that diverges from the operator's**, which keeps driving PipelineRuns for CRD-reconciled functions. That divergence costs nothing while the console creates no `Function` CRs, and binds when SRVOCF-854 makes the CR the index ([O2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator)). Whether that is acceptable is [question 7](#still-open), and if it ever outweighs speed and dependency weight, C2 is the documented way back.

**C5 is the strongest challenger**, and on ownership it beats C1, needing no job image to compose and no SCC to grant because the build runs in OpenShift's own builder pod. It loses on two independent counts, runtime coverage and the BuildConfig lifecycle, either of which is enough. Both are set out in its own section and put to reviewers as [question 4](#still-open).

**The job image is a stopgap, and [G1](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions) is the way out.** The five-step split exists only because func has no daemonless local builder, and the pieces to fix that are already in func's tree, so [G1](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions) is a local strategy chaining them. With it the Job runs `func deploy` and nothing else, and the per-runtime scripts-URL mapping, the subuid-capable base and the `TMPDIR` placement stop being ours to reproduce.

---

## 6. Part 3: The combination

### 6.1 How source reaches the Job

C1 is indifferent to which store wins: the Job is fed one way or another under either bet. What differs is the feeding, and one bet makes the question disappear:

| | An init container fetches its own source | The backend materializes and delivers |
|---|---|---|
| **S3** | `git clone` from the store's Service, which makes the store reachable from build Jobs in every function namespace: the network-posture trade, reworded as [question 2](#still-open). The init container is ours, so it can present a credential without the Tekton ServiceAccount-secret machinery the C2 version of this question needed | plugin scratch space plus a delivery mechanism ours to build, and the store stays reachable only by the plugin |
| **S5** | the init container pulls the artifact from the internal registry with credentials the namespace already holds for image pulls. Nothing new becomes reachable by anything | same as the S3 cell, and strictly worse than the column beside it |

Under S5 the first column wins outright. Under S3 it is a genuine trade (isolation posture against plugin scratch space), decided with [question 2](#still-open).

### 6.2 The combination: C1, with the store untied

The CI is decided ([section 5](#5-part-2-cicd-options)): builds run as Jobs executing the productized func. The store is not: [section 4](#4-part-1-scm-options) ended in two finalists, and the choice turns on two levers, [question 3](#still-open) and [question 6](#still-open). Both candidate combinations are presented here symmetrically, because the remaining decision belongs to the reviewers, not to this document.

**What both combinations buy**, since it is most of the value and none of it depends on the bet:

- **Onboarding.** No GitHub account, PAT or repo. Create collapses from ten steps to roughly four: scaffold, write to the store, provision namespace RBAC, create the build Job.
- **Auth fragility disappears rather than moving.** The build runs on the cluster as a namespace ServiceAccount. No kubeconfig, no 7-day token, no `KUBECONFIG_EXPIRE_AT`, no `refreshKubeconfig` on save. Both [section 2.4](#24-validating-the-tickets-pain-points-against-the-code) compound failures die with it: there is no exported credential for an out-of-band push to misuse, and identity is resolved per build, so a recreated namespace recovers on the next build instead of orphaning the function.
- **One admitted write path, one deployment path.** Store functions have no external repo to mangle, and validation happens where the store admits writes. Builds always run on-cluster from the store regardless of whether an SCM is connected. [section 6.3](#63-how-github-stays-opt-in) lists what that retires.
- **Testability.** e2e runs against the cluster with no external dependency and, for the first time, actually can execute a build and a deploy.
- **What both cost:** a job image we own (func, buildah, s2i builders, mirrored per [O4](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator)), the build-orchestration glue taken over from `PipelinesProvider`, and the divergence from the operator's build path that [section 5](#5-part-2-cicd-options) sets out and [question 7](#still-open) puts to reviewers.

**Combination A: S3 + C1.** One single-replica store workload (Deployment, PVC, Service) serving bare git repos. The Job either clones from it in an init container or is fed by the backend ([question 2](#still-open)).

| On the cluster | Count | Holds |
|---|---|---|
| Store workload + PVC | one, cluster-wide | every function's bare repo, the source of truth |
| Build Job + `emptyDir` scratch | one per build | transient, gone when the Job completes |

Plus: versioning, diff and rollback free, [O1](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator) dissolving since the CRD takes `spec.repository.url` unchanged, and git-native developer access available behind a Route if [question 3](#still-open) wants it. Minus: a new operand to ship, reconcile, monitor and back up ([O3](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator)), a SPOF for authoring that is [settled acceptable for tech preview](#settled) and a GA-review risk, and the store-reachability trade of [question 2](#still-open).

**Combination B: S5 + C1.** No store workload at all: an ImageStream per function holds source artifacts versioned by tag, and the Job's init container pulls the source with credentials the namespace already has.

| On the cluster | Count | Holds |
|---|---|---|
| ImageStream per function | one per function, namespaced | the function's versions as tags, and the RBAC-enforceable index |
| Build Job + `emptyDir` scratch | one per build | transient |

Plus: zero new infrastructure, no SPOF, both plugin replicas writing concurrently, scoping ([P11](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo)) made simpler because ImageStreams are namespaced objects under cluster RBAC, and nothing new becoming reachable by anything. Minus: the tag-based versioning model is ours to design and keep correct, [O1](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator) returns as in-team work, "what changed" is a backend comparison, a whole-tree layer per save counts against image quota, and CLI interop would need [G5](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions) plus a versioned contract ([P2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo)). The gate is that unique immutable tags survive the pruner's defaults but nothing we own can protect them from a cluster-wide `keepTagRevisions=0` ([question 6](#still-open)).

**The decision rule**, restated from [section 4](#4-part-1-scm-options) so this chapter stands alone: [question 3](#still-open) answering git-native picks A. Answering func-brokered or console-only, with [question 6](#still-open) accepting the pruner exposure, picks B, while question 6 rejecting it picks A. And [question 1](#still-open) answering yes re-enters S4 against A only.

### 6.3 How GitHub stays opt-in

Each function keeps the SCM it was created with as its authoritative source. The SCM determines which CIs can build it:

| Authoritative SCM | Compatible CIs |
|---|---|
| the in-cluster store (the default) | the default CI (C1) only |
| GitHub | the default CI (C1), or GitHub Actions |

**The store cannot pair with Actions**: runners are off-cluster, so building from the store means exposing it beyond the ClusterIP Service and exporting credentials into GitHub secrets - the [section 2.4](#24-validating-the-tickets-pain-points-against-the-code) compound failure rebuilt around a different secret.

**How the matrix grows.** The default pairing, the winning store plus C1, is what the speed work targets. It must be, and stay, the fastest way to build a function, so the [section 5](#5-part-2-cicd-options) levers land there first and other pairings inherit what they can.

The compatibility requirement is asymmetric. The on-cluster CI has to work with every SCM, present and future, because we own its source fetching: a new SCM is an adapter on the fetch side, not a new build path. The reverse does not hold. An SCM need not work with every CI, and an external CI pairs only where we deliberately make it, which is why the store cannot pair with Actions.

GitHub already works with the default CI, so a GitHub function can take the same build path as a store function, and Actions becomes a per-function choice rather than a requirement. The clone credential, the user's PAT, still has to reach the Job's namespace, which is the distribution problem [question 2](#still-open) raises for a served store and this document does not answer. How the matrix may grow:

| | on-cluster CI (C1, the default) | GitHub Actions | GitLab CI/CD *(future)* | in-cluster Tekton *(future)* |
|---|---|---|---|---|
| **the in-cluster store** *(the default)* | ✅ the default pairing, and the speed target | ❌ never: off-cluster runners would need the store exposed and credentials exported | ❌ same reason as Actions | ✅ should work |
| **GitHub** *(today)* | ✅ from the start, Actions becomes a per-function choice | ✅ today's flow | ❌ not owed | ✅ should work |
| **external GitLab** *(future)* | ✅ by construction: just another git remote to the fetch side | ❌ not owed | ✅ its native pairing | ✅ should work |

---

---

## 7. Open questions

### Settled

These are the decisions that could still move the recommendation and are settled, with the rationale living where it applies. Everything else is in the still-open table below.

| | Decision | Where |
|---|---|---|
| Can a third-party forge ship inside the product? | **Preferably no, unless [question 1](#still-open) says otherwise.** The external-product criterion eliminates S4, S9 and S11 up front | [section 4](#4-part-1-scm-options), "What matters, and what it eliminates" |
| Which CI/CD for the default path? | **C1, func tooling in a Job**, on the stated goals of speed and no dependencies. C5 is the near miss, losing on two independent counts - it cannot build python or go without reproducing func's scaffolding, and founding a GA surface on BuildConfig is a lifecycle judgment reviewers may not accept. [Question 4](#still-open) puts both to reviewers, [question 7](#still-open) puts the divergence from the operator's build path to them, and C2 remains the documented way back | [section 5](#5-part-2-cicd-options) recommendation |
| Who owns the store? | **The operator, under either store bet.** It owns and deploys the workload and PVC under A, and owns the ImageStream retention and pruning policy under B. [SRVOCF-1095](https://redhat.atlassian.net/browse/SRVOCF-1095) will later move the store's *location* to the plugin, only its location, while owner and deployer stay the operator | [O3](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator), [work breakdown](2026-12-11-SRVOCF-1165-work-breakdown.md) |
| Can a function's authoritative SCM change after creation? | **No - each function keeps the SCM it was created with.** The SCM is chosen at create and stays authoritative ([section 6.3](#63-how-github-stays-opt-in)), which is what takes publish and mirroring out of the design entirely | [section 6.3](#63-how-github-stays-opt-in) |
| Does SRVOCF-854 land inside this work or after it? | **After this work.** The store's own enumeration is the registry of functions meanwhile, and the `Function` CR as the RBAC-enforcing index, with [O2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator)'s full binding, follows when it lands | [section 4](#4-part-1-scm-options) list column, [O2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator) and [P11](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo) in the [work breakdown](2026-12-11-SRVOCF-1165-work-breakdown.md) |
| Is a single-replica store acceptable? | **Yes for tech preview, revisit at GA.** Authoring stops, serving does not, and a failed save is retryable because the editor holds the tree. This is what keeps combination A alive | [section 4](#4-part-1-scm-options), cost baseline |
| What build latency is acceptable? | **Faster is better**, so the speed work targets the default pairing first ([section 6.3](#63-how-github-stays-opt-in)) and the cheapest levers come first | [section 5](#5-part-2-cicd-options), "Where build time goes" |

### Still open

Every one of these gates the work: none can be answered by building, and each answer changes concrete work in the [work breakdown](2026-12-11-SRVOCF-1165-work-breakdown.md). Tagged by what an answer would move.

| | Question | Moves |
|---|---|---|
| 1 | **Should we ship a third-party forge inside the product?** The external-product criterion eliminates S4 (Gitea/Forgejo) up front, but a yes re-enters it against combination A only, where it matches S3 on footprint and saves us code. The genuine gap it closes is repo lifecycle, since smart HTTP has no create or delete verb at all. Its file-read API saves effort rather than adding capability, since S3 reads the tree in one go-git fetch and the forge reads it in one archive request. S9 and S11 are dead at any answer | The [section 6](#6-part-3-the-combination) untie |
| 2 | **Under combination A, does the build Job fetch source from the store, or does the backend deliver it?** Fetching means the store is reachable from build Jobs in every function namespace, admitted by a label-based NetworkPolicy (the operator can already manage these, since `config/openshift/rbac/networkpolicy_clusterrole.yaml` grants `networkpolicies` create, delete, update and patch, and any user who can create a pod carrying that label in their own namespace can reach the store), though the init container is ours and can present a credential without the Tekton ServiceAccount-secret machinery the C2 version of this question needed. Backend delivery keeps the store plugin-only, at the cost of plugin scratch space and a delivery mechanism ours to build. Under B the question dissolves: the Job pulls from the registry with credentials it already holds | A's network posture, source delivery to the Job ([P4](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo)) |
| 3 | **Git-native, func-brokered, or console-only developer access to the store?** One of the two levers that pick the store ([section 6.2](#62-the-combination-c1-with-the-store-untied)). Git-native needs a Route plus per-user auth against the cluster's OAuth and favors A, since only a served git store can offer it. Func-brokered (`func pull`/`func push` through the plugin's API) keeps the store cluster-internal, costs two func commands and a versioned store contract ([P2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo)), and dissolves B's biggest objection. Console-only (no developer access for now) dissolves it too and drops [G5](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions) and [P2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo) from scope entirely, and it is deferrable rather than permanent, since a Route can be added to A later. Build, run and deploy locally are already func behaviour and not part of this question | The [section 6](#6-part-3-the-combination) untie, func's store access ([G5](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions)), the store contract ([P2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo)), the store's network posture |
| 4 | **Would we revive C5, and it takes two yeses, not one.** C5 is attractive enough to be worth asking: it needs no job image and no SCC grant of ours, because builds run in OpenShift's own builder pod under an SCC every cluster already binds. But reviving it clears two independent gates, and either one alone kills it. **First, the lifecycle gate: is `build.openshift.io` a supportable foundation for a new product surface?** A Shipwright migration path exists, in the form of a [Crane migration plug-in](https://developers.redhat.com/articles/2026/11/13/migrate-buildconfigs-builds-openshift-crane-plugin) shipped in late 2026 and still Developer Preview. A migration tool is evidence that a path exists, not a commitment to retire BuildConfig, which is not deprecated and is still documented through 4.22. The judgment, and it is a judgment rather than a fact, is whether founding a new GA surface on an API with a published migration path means inheriting that migration later and defending the choice at GA review. **Second, the technical gate: is reproducing func's s2i scaffolding outside func acceptable?** C5 builds node and quarkus untouched, but python and go need func's generated project staged the way func's `assemble` stages it, and that cannot be injected through `sourceStrategy.scripts`. Reimplementing it in the backend leaves us owning a copy of a contract that moves with func. A no to either leaves C1, and note that [G1](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions) improves C1 rather than reviving C5 | The CI/CD recommendation itself |
| 5 | **What replaces the failed-run click-through?** A Job has no external URL, so today's Actions run link has no successor: deep-link to the console's Jobs or Pods view (free, but hands the user out of our UI), reuse the pod logs, or stream logs over SSE as `SRVOCF-1035` prototyped. A `view`-only user can already read `pods/log`, so the log-based options need no RBAC of ours. Ignoring it is a diagnosability regression against today | The failed-run click-through replacement ([P6](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo)), failure UX |
| 6 | **Under combination B, is the pruner exposure acceptable?** Source artifacts under immutable unique tags survive the pruner's defaults, but `ImagePruner` is a cluster-scoped singleton with no namespace or repository exemption, so a legitimate admin setting of `keepTagRevisions=0` removes the per-tag revision floor and nothing we ship can carve source out of it. Versions then become eligible for pruning once they pass the age and active-reference checks as well, which is narrower than total deletion, and the exact behaviour for source artifacts on 4.22 is unverified. Accepting it for tech preview means documenting a cluster-wide admin constraint as a product requirement, and rejecting it eliminates B. A carries no equivalent exposure | The [section 6](#6-part-3-the-combination) untie, the store's retention policy ([O3](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator)) |
| 7 | **Is a console build path that diverges from the operator's acceptable?** C1 builds with Jobs while the operator keeps driving PipelineRuns for CRD-reconciled functions, so the product would build functions two ways, with two step sequences and two mirroring surfaces to keep equivalent. It costs nothing while the console creates no `Function` CRs, and binds when SRVOCF-854 makes the CR the index ([O2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator)). A yes is the recommendation as written. A no flips the default to C2, which reinstates OpenShift Pipelines as a hard dependency and gives up C1's latency, and is the one answer that undoes [section 5](#5-part-2-cicd-options) | The CI/CD recommendation, operator reconciliation ([O2](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator)), source delivery ([P4](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo)), the Job watcher ([P5](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo)), the job image ([P12](2026-12-11-SRVOCF-1165-work-breakdown.md#in-this-repo)), mirroring ([O4](2026-12-11-SRVOCF-1165-work-breakdown.md#in-openshiftfunctions-operator)) |
