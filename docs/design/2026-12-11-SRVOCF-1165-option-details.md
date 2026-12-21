# SRVOCF-1165: SCM and CI option details (companion document)

**Status:** Reference. Full text of the options that lost or were parked, extracted from the exploration for further reading.

**Date:** 2026-12-11

**Jira:** [SRVOCF-1165](https://redhat.atlassian.net/browse/SRVOCF-1165)

**Companion to:** [2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md)

---

This document holds the complete sections for every option the exploration did **not** carry forward in full: the SCM options S1, S2, S4, S6, S7, S8, S9, S10 and S11, and the CI/CD options C2, C3, C4, C6 and C7. The main document summarizes each of them in a few lines and links to the matching section here. The finalists' detail (S3, S5, C1, C5) stays in the main document.

References to work items (P#, O#, G#) resolve in the main document, not here. Open questions link to the main document's [open-questions table](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#still-open).

---

## Part 1: SCM options

Context for every PVC-backed option below: the plugin backend runs two replicas and no PVC can be attached to its pods, so each of these options requires a dedicated single-replica store workload of our own. That cost baseline is set out in the main document, [section 4](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#4-part-1-scm-options).

### S1. Zip file snapshots in a PVC

```mermaid
flowchart LR
  subgraph P["faas-console-plugin Deployment, 2 replicas"]
    R1["replica 1"]
    R2["replica 2"]
  end
  subgraph S["function-store Deployment, 1 replica"]
    ST["store backend<br/>bespoke HTTP API"]
  end
  R1 -->|HTTP| ST
  R2 -->|HTTP| ST
  ST -->|mounts RWO| V[("PVC<br/>one zip per version")]
  R1 -->|"trigger + upload source"| B["Build"]
```

A new zip per change. A cluster-side build cannot clone it, so we exemplified the upload path.

**Upside:** the format needs no design, rollback is "restore snapshot N", and there is exactly one write path, which narrows the broken states the UI has to cope with (see the main document, [section 4](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#4-part-1-scm-options) "What 'loss of control' actually resolves to").

**What it needs:** a second backend service of our own, per the replica constraint above, and its full cost:

- a new Deployment at one replica, which alone mounts the PVC
- a container image for it (it can be the same image as the plugin with a different entrypoint, which keeps one build pipeline)
- a bespoke HTTP API between plugin and store, which we design, document, version and keep compatible across upgrades
- the versioning model itself: how "latest" resolves, how the index updates atomically, how snapshots are pruned
- the operational surface: readiness, backup, restore, upgrade, and a new failure mode to debug

Plus source delivery: any build that does not fetch its own source needs the plugin to move the stored bytes to the builder, and under func's upload mode ([section 3.1](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#31-how-source-reaches-a-build-and-what-actually-needs-a-git-url) of the main document) that means unpacking the whole tree to local disk first, an ephemeral-storage budget and a temp-directory lifecycle. A CI that accepts a tar stream avoids the disk step, but that is the CI's decision, not the store's.

**Downside:** storage grows by the whole tree on every edit (a quarkus scaffold with a lockfile rewritten on each save), comparing two versions means unpacking both, and the `Function` CRD cannot describe it without an API change (O1). Every save also serializes a whole zip and every read pays zip access.

### S2. Git bare repos in a PVC, not served

One bare repo per function on a PVC mounted by a single-replica store workload. Nothing is exposed over the network: git is the on-disk format, not a service.

```mermaid
flowchart LR
  subgraph P["faas-console-plugin Deployment, 2 replicas"]
    R1["replica 1"]
    R2["replica 2"]
  end
  subgraph S["function-store Deployment, 1 replica"]
    ST["store backend<br/>bespoke HTTP API"]
  end
  R1 -->|HTTP| ST
  R2 -->|HTTP| ST
  ST -->|mounts RWO| V[("PVC<br/>bare git repos")]
  R1 -->|"trigger + upload source"| B["Build"]
```

One bare repo per function, read and written by the store backend with go-git. A cluster-side build cannot clone it, so the build gets source by materialize-and-upload.

A note on the term, since it is jargon: a bare repo is a normal repo without a working tree. The contents of what would be `.git/` sit at the top level, conventionally in `myfunc.git/`. It is what every git server stores. Ordinary git commands still work on it, all the read ones (`git log`, `git show`, `git ls-tree`, `git diff`) and the ref-writing ones. Only the working-tree commands (`checkout`, `status`, `add`) do not apply, and we never need those. So the store stays inspectable with standard tooling even though nothing is served: someone debugging can `oc exec` in and run `git log`, or clone it locally for a look.

**Upside:** the versioning model is one we neither design nor keep correct, with rollback, pruning and delta compression already solved inside it. `go-git/go-git/v5` and `go-billy` are already transitive dependencies, so no new direct dependency. And `git diff` between two stored versions is a primitive we get for nothing, which is what makes the "skip the build when only configuration changed" lever in [section 5](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#5-part-2-cicd-options) of the main document cheap to implement.

**What it needs:** the store workload, meaning a single-replica Deployment alone mounting the PVC, a Service, and a bespoke tree-read and tree-write HTTP API we design and version. It also needs **go-git as the sole enforced writer**, because its locking cannot coordinate with anything else (below). Builds are fed by upload rather than clone, which under func means plugin scratch space and a temp-directory lifecycle. And the `Function` CRD needs a non-git source type (O1).

**What go-git's ref discipline actually is**, since it decides the writer rule above. The gap is not compare-and-swap: `CheckAndSetReference` is a correct CAS, and of 50 concurrent writers against one base exactly one succeeds (though plain `SetReference` without it is silent last-writer-wins). The gap is coordination. go-git's advisory `flock()` and C git's `<ref>.lock` are **mutually invisible**, so a `git gc`, a server-side hook or an `oc exec` debug session shares no exclusion with the backend's writes. Separately, go-git writes loose refs in place, truncate-then-write, where C git writes a lock and `rename()`s it over, so a crash mid-write can tear a ref under go-git and cannot under C git. Hence the rule: nothing but go-git ever writes the repo.

**Downside:** no git URL, so nobody can clone the function with their own git client. And it carries git's machinery for a user who never sees it, which is the substance of the objection in [section 7](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#7-open-questions) [question 3](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#still-open) of the main document.

### S4. Forgejo or Gitea on cluster

```mermaid
flowchart LR
  subgraph P["faas-console-plugin Deployment, 2 replicas"]
    R1["replica 1"]
    R2["replica 2"]
  end
  subgraph G["Gitea Deployment, 1 replica"]
    GT["gitea pod<br/>git smart HTTP + REST API<br/>one service account, no end users"]
  end
  R1 -->|HTTP| GT
  R2 -->|HTTP| GT
  GT -->|mounts RWO| V[("PVC + sqlite<br/>repos")]
  R1 -->|trigger| B["Build"]
  B -->|"git clone"| GT
```

Evaluated here purely as a store. Its ability to run our existing workflow is a CI/CD property, assessed separately as C4.

**Scoped deliberately as a cluster-internal git server: no Route, no end-user access, one service account.** Exposing a forge to users raises its own problems and buys little here, since the console is the interface. That scoping removes most of the usual objections, so what remains is the store evaluation.

**Upside:** it supplies out of the box a real REST API for creating and deleting repositories, and a contents API where reading a file is a plain GET. Git smart HTTP is included, so the build clones directly. The API is GitHub-shaped, so much of the existing client code survives. It is one Deployment with a sqlite backend and a single PVC, no second database to run. And with no Route and no end users, there is no second login and no OIDC integration to build, and the attack surface shrinks to a cluster-internal Service.

**It is not, however, a drop-in on OpenShift.** Neither the stock `gitea/gitea` image nor its `-rootless` variant starts under the default `restricted-v2` SCC: Gitea validates its own runtime identity and aborts with `mustCurrentRunUserMatch(): Expect user 'git' but current user is: 1000740000` when OpenShift assigns a UID from the namespace range, and its startup also chmods paths it does not own. Making it run means pinning the UID, arranging volume ownership and granting an SCC - work that is well-trodden in the community but is ours to carry and re-validate on every Gitea bump. That recurring OpenShift-fit cost sits on top of the CVE cadence below, and belongs in [question 1](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#still-open) of the main document.

**What it needs:** the Deployment, Service and PVC, a service account and repo provisioning through the API, and a NetworkPolicy. Before any of that, it needs a product decision (open [question 1](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#still-open) of the main document): Red Hat ships neither Gitea nor Forgejo, so adopting one means owning its CVE cadence inside a supported product, and picking between two diverged projects.

**Downside:** Gitea logged 155 advisories between 19 April and 19 October 2026, a patch stream somebody has to track even when nothing is exposed. The two projects have diverged (Forgejo v10.0 was the last able to import a Gitea database, and only from Gitea 1.22 or older), so the choice is a long-term bet. It is a substantially larger body of third-party code holding every user's source than a CGI serving bare repos. And the web UI that would have been a free history and diff browser is unreachable under the scoping, since reaching it means exposing the forge.

### S6. Incremental diff snapshots in a PVC, served from memory

```mermaid
flowchart LR
  subgraph P["faas-console-plugin Deployment, 2 replicas"]
    R1["replica 1"]
    R2["replica 2"]
  end
  subgraph S["function-store Deployment, 1 replica<br/>working tree in memory"]
    ST["store backend<br/>bespoke HTTP API"]
  end
  R1 -->|HTTP| ST
  R2 -->|HTTP| ST
  ST -->|mounts RWO| V[("PVC<br/>delta chain")]
  R1 -->|"trigger + upload source"| B["Build"]
```

Working tree in memory (go-billy memfs), deltas persisted. That asymmetry is the option: the working-tree half is off the shelf (go-billy is already a transitive dependency), while no library in our stack produces a file-tree delta chain - that half is ours to design, which is the substance of the downside below. A cluster-side build cannot clone it, so builds are fed by the backend.

**Upside:** the fastest option for read and write by a wide margin, and cheap to persist. Fits the observation that we need almost none of git's surface.

**What it needs:** a store workload (single-replica Deployment, PVC, bespoke HTTP API) and an in-memory index. Then a delta-chain format with compaction, crash consistency and recovery, all ours to design and keep correct, plus a startup path that rebuilds the working tree by replaying that chain, with compaction bounding the replay length, since an unreplayable chain is total data loss. Builds are fed by upload rather than clone, which under func means plugin scratch space and a temp-directory lifecycle. And the `Function` CRD needs a non-git source type (O1).

**Downside:** this is building a version control system: delta format, compaction, crash consistency and recovery are ours to get right and to keep right. The whole corpus is also resident, so memory scales with total stored source rather than with what is being edited, and the read and write speed claimed above holds only if a save does not wait on the delta append.

### S7. SQLite in a PVC

```mermaid
flowchart LR
  subgraph P["faas-console-plugin Deployment, 2 replicas"]
    R1["replica 1"]
    R2["replica 2"]
  end
  subgraph S["function-store Deployment, 1 replica"]
    ST["store backend<br/>bespoke HTTP API, single writer"]
  end
  R1 -->|HTTP| ST
  R2 -->|HTTP| ST
  ST -->|mounts RWO| V[("PVC<br/>one sqlite file")]
  R1 -->|"trigger + upload source"| B["Build"]
```

Structurally this is the opaque-snapshot store again: a single-replica workload, a PVC, and a bespoke HTTP API that the plugin calls - **no SQL crosses the wire**, and there is no database server to run. SQLite is a C library linked into the store backend. What it changes is the inside: instead of snapshot files plus a hand-maintained index, every function's snapshots, index and metadata live in **one file on the volume**. The function code itself is stored in the database - each version's files become rows, `(version, path, content)` - so content and index are one transactional unit, which is the point of choosing an engine. A design where sqlite merely points at zip files beside it would split the write path again and forfeit the atomicity. The backend answers the API's read calls by querying that file, and writes each save as a single transaction, so a save commits or rolls back as a whole and a crash mid-write is undone by the journal. And the single file means a single writer by design, which happens to match the store's single replica.

It is best read as an implementation choice for the snapshot model rather than a different model: what a version is, how "latest" resolves, and how history is pruned are still ours to design. SQLite supplies the lookup and the atomicity, not the versioning.

**Upside:** transactional writes, and one easy-to-back-up file.

**What it needs:** a store workload (single-replica Deployment, PVC, bespoke HTTP API), and a versioning model on top, which is ours to design, since sqlite is a storage engine rather than a versioning model. Builds are fed by upload rather than clone, which under func means plugin scratch space and a temp-directory lifecycle. And the `Function` CRD needs a non-git source type (O1).

**Downside:** its single-writer requirement is free here only because the store workload is single-replica regardless, and the usual locking caveats on networked volumes still apply. Storage grows by the whole tree per saved version, with no cross-version delta and no compression unless the store adds it, so the file is bigger than the same trees zipped. Reclaiming deleted versions' space also means choosing a vacuum mode when the database is created, since switching later needs a full `VACUUM` that rewrites the file under an exclusive lock with room for a second copy while it runs.

### S8. Kubernetes-native: source in a CR or ConfigMap

```mermaid
flowchart LR
  BE["faas-console-plugin<br/>2 replicas, stateless"] -->|CRUD CR or CM| API["kube API server"]
  API -->|persists to| V[("etcd<br/>1MiB per object, 8.6GB per cluster,<br/>no version history")]
  BE -->|"trigger + upload source"| B["Build"]
```

**Upside:** discovery and source become one object, in the CR form (see below - the ConfigMap form cannot hold a tree at all).

**First, what "source in an object" can actually mean**, because the two object types differ and it is not obvious. Binary content is not the obstacle: a ConfigMap has a `binaryData` field alongside `data`, so arbitrary bytes are allowed, carried base64-encoded and therefore costing 4/3 of their size against the object budget. The obstacle is **shape**. A ConfigMap is a flat map whose keys are validated against `[-._a-zA-Z0-9]+`, so a key cannot be a path: storing `src/main/java/functions/Function.java` is rejected outright. A source *tree* therefore cannot be one file per key. The two ways round it are to flatten paths into legal keys, which is a lossy encoding we would have to invent and reverse, or to put a tarball under a single key - at which point the object is an opaque blob and S8 has become S1 with etcd as the volume, losing the one thing that made it attractive. (A related trap: `oc create configmap --from-file=<dir>` is not recursive. On a quarkus scaffold it silently captures the seven top-level files and drops everything under `src/`, which makes it easy to measure this option as far smaller than it is.)

A **custom resource does not share that limitation**: paths live in values rather than keys, so a `spec.files[]` array of `{path, content}` models a tree faithfully. On that point CRs and ConfigMaps are *not* alike, and only the CR form is a real candidate.

**Rejected anyway, and not on size.** A whole scaffold stored as a gzipped tar in one key is 5.4KB for go, 5.7KB for python, 18KB for quarkus and 45KB for node, against an enforced ceiling of exactly 1,048,576 bytes - over twenty times the headroom even for the largest, and every one of them is accepted by the API server. What rules S8 out is everything after the first version. There is no history: `generation` and `resourceVersion` track current state only, so versioning means one object per saved version. And etcd is a replicated consensus store for cluster state, not a content store - every write goes through raft to every control-plane member, and the whole cluster shares a single backend quota, 8.6GB on a default install. A store whose growth competes with the cluster's own state fails the cluster rather than the user.

### S9. GitLab CE on cluster

```mermaid
flowchart LR
  GL["GitLab CE<br/>Rails, Sidekiq, Gitaly"]
  BE["faas-console-plugin<br/>2 replicas"] -->|REST API| GL
  GL -->|connects| PG[("Postgres")]
  GL -->|connects| RD[("Redis")]
  GL -->|mounts RWO| V[("PVC: repos")]
  B["Build"] -->|"git clone"| GL
  BE -->|trigger| B
```

**What it is:** a full forge, a Rails application with Postgres, Redis, Sidekiq and Gitaly to operate. It can be scoped cluster-internal on one service account exactly as S4 is, so the end-user login is avoidable and is not what rules it out.

**Upside:** complete forge capability out of the box.

**Downside:** four backing services to run and upgrade.

### S10. Snapshots in ODF object storage

```mermaid
flowchart LR
  subgraph ODF["ODF, an extra operator<br/>with a node and disk footprint"]
    NB["NooBaa<br/>S3 endpoint"]
    NB -->|serves| V[("bucket")]
  end
  BE["faas-console-plugin<br/>2 replicas, stateless"] -->|"GET / PUT objects (S3)"| NB
  OBC["ObjectBucketClaim"] -.->|"provisions bucket, Secret, ConfigMap"| NB
  BE -->|"trigger + upload source"| B["Build"]
```

Not a format but a **substrate swap**: source objects live in a bucket obtained through an `ObjectBucketClaim`, so both plugin replicas read and write concurrently and nothing has to drop to one replica, removing the replica constraint outright. The operator already understands `objectbucket.io` claims and ships an `ObjectBucketSource` controller, so the concept is not foreign to the product.

**How the claim works.** The `ObjectBucketClaim` (`objectbucket.io/v1alpha1`) is a namespaced CR, a PVC's counterpart for a bucket: when fulfilled, NooBaa returns the bucket, a Secret with AWS-style credentials and a ConfigMap with the S3 endpoint, after which the plugin speaks plain S3 and both replicas use the same credentials concurrently. NooBaa can back the bucket with a PVC-backed pool, Ceph RGW or an external cloud endpoint, so where the bytes land does not concern us. What ODF costs is the point, though. It is an extra operator rather than part of the platform, carrying a node and disk footprint that every cluster wanting functions would have to run, and standalone NooBaa is not a supported product, so the whole of ODF is what gets installed to obtain one bucket. Reaching a provider S3 directly is out of scope for the same reason this ticket exists - an external dependency with credentials and egress, dead on disconnected clusters.

**Upside:** no RWO constraint, no single-replica compromise, no separate store workload, and no volume to size, resize or back up by hand. Durability and replication come from the bucket.

**What it needs:** ODF, the `ObjectBucketClaim` handled by the operator or the plugin, and a snapshot versioning model of one object per version, ours to design. NooBaa's S3 bucket versioning is only a partial assist, since versioning operations work on pool-backed buckets but version retrieval and delete markers are absent from its compatibility table, so the model must not depend on it. It also needs conditional-write coordination for concurrent writers, whose support varies across S3 implementations. Builds are fed by upload rather than clone, which under func means plugin scratch space and a temp-directory lifecycle. And the `Function` CRD needs a non-git source type (O1).

**Downside:** ODF is an extra operator with a real node and disk footprint, which every cluster that wants functions would have to install and operate. More decisively, S5 reaches the same place with nothing installed, because the internal registry already serializes concurrent writers and needs no volume of ours, which leaves S10 adding a dependency for a property we have free. It also **constrains the format** to snapshot-style objects, one per version: a git-based format would need an object-storage `storage.Storer` that go-git does not provide, and one written by hand would be slow without a cache layer.

### S11. Tangled on cluster

```mermaid
flowchart LR
  subgraph P["faas-console-plugin Deployment, 2 replicas"]
    R1["replica 1"]
    R2["replica 2"]
  end
  subgraph K["knot Deployment, 1 replica<br/>single Rust binary<br/>git over SSH + HTTP"]
    KS["knot-server"]
  end
  R1 -->|"git push / fetch<br/>repo lifecycle via XRPC, DID-anchored auth"| KS
  R2 -->|git push / fetch| KS
  KS -->|mounts RWO| V[("PVC<br/>bare repos + ACL files")]
  B["Build"] -->|"git clone"| KS
  KS -.->|"identity delegated out:<br/>DIDs, PDS-fetched SSH keys,<br/>relays and indexers"| AT["AT Protocol layer<br/>not wanted here"]
```

A knot (the self-hosted git server component) is a single Rust binary serving git over SSH and HTTP, with git itself as the only store, no database: bare repos and ACL files on a volume, identity delegated to AT Protocol (DIDs, PDS-fetched SSH keys, admin invite codes), CI on separate components (spindles), discovery on relays and indexers. It is open source, MIT licensed with the brand assets excepted, developed as a monorepo (`knot2`, `spindle`, `bobbin`, frontend and docs) by a small core team.

**Upside:** a git server off the shelf, and the lightest forge-shaped one: one binary, one PVC, no database to operate, SSH and HTTP transports, LFS and ACLs included. It presents a real git URL, so the `Function` CRD is satisfiable as-is, clone mode works, and the versioning model is not ours to design.

**What it needs:** a knot Deployment, PVC, Service and NetworkPolicy, with the identity layer scoped or disabled. Repo lifecycle runs through the XRPC API (`org.tangled.repo.createRepo`, `deleteRepo`), with the store's service account riding the DID-based auth, meaning service-auth JWTs minted via `org.tangled.repo.mintToken`, or falling back to the legacy admin-secret path.

**Downside:** the API surface is AT Protocol-shaped, not GitHub-shaped. Repository lifecycle and git reads exist as XRPC verbs (`org.tangled.repo.createRepo`, `org.tangled.git.getTree`, `getBlob`, `getDiff` and a rich set besides), so the capability is present - but none of the existing `scm.Client` code survives, and authentication rides the DID machinery (service-auth JWTs minted through repo DIDs, signing keys sealed by the knot), which a cluster-internal service account must be contorted to use. It is self-hosted, not managed: we still run the Deployment, PVC, Service, upgrades and backups. And its supportability is where open [question 1](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#still-open) of the main document bites hardest: a small core team, the server mid-migration from Go to Rust (with a do-not-use-`latest` warning), and no advisory process at the scale a supported product would need. Its one interesting idea, git as the only store with no database, is a well-tested insight with an identity protocol attached.

---

## Part 2: CI/CD options

### C2. Tekton, via func's own `--remote`

```mermaid
flowchart LR
  BE["faas-console-plugin<br/>invokes func deploy --remote<br/>(library call or binary)"] -->|"Pipeline once, PipelineRun per deploy,<br/>both from func's embedded template"| PR
  subgraph PR["PipelineRun, one per deploy"]
    direction LR
    S1["fetch-src<br/>(skipped in upload mode)"] --> S2["func-scaffold"] --> S3["generate<br/>(s2i)"] --> S4["build<br/>(buildah)"] --> S5["func-deploy"]
  end
  STORE[("source store<br/>per [section 4](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#4-part-1-scm-options) outcome")] -->|"clone mode: git clone"| S1
  BE -->|"upload mode: tar stream"| UP["volume-uploader pod<br/>(transient)"]
  UP -->|untar| V[("build PVC, one per function<br/>source/ and cache/")]
  V -->|"workspace, mounted by every step"| PR
  S4 -->|"buildah push"| R[("internal registry")]
  S5 -->|"create/update"| KSVC["Knative/KEDA Service"]
```

Let func create the `Pipeline` and `PipelineRun`, by invoking `func deploy --remote` ([section 3.1](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#31-how-source-reaches-a-build-and-what-actually-needs-a-git-url) of the main document) either as a library call or by shelling out to the binary as the operator does. We write no Tekton YAML.

**Upside:** the mechanism the operator already drives, so one build path across the product. Covers all four runtimes via s2i and pack. Caching workspace, failure log extraction and cleanup already implemented. **Both source modes work, so this option is indifferent to the [section 4](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#4-part-1-scm-options) outcome.** Status maps onto the existing four-value SSE contract by watching PipelineRuns.

**Downside:** OpenShift Pipelines becomes a hard dependency of the plugin, and is not even an OLM-declared dependency of the operator today. A node function deploys in about 80 seconds on a warm single-node cluster, against roughly 30 for the same function under C1. Treat both as preliminary: single runs on one warm-cache single-node cluster, not an averaged benchmark. The gap looks structural rather than incidental. The run materialises four images before user code compiles - func-utils, `pipelines-git-init-rhel9`, `rhel9/buildah`, and the runtime's s2i builder image that `buildah bud` resolves from the `FROM` line. The git-init image is pulled even in upload mode, where the `fetch-src` step is skipped, because Tekton still materialises every step as a container. It also provisions one RWO PVC per function per builder per source-mode - `func-<hash>-s2i-upload-pvc`, requested at 750Mi - before any step runs, which is both latency and a per-function object to garbage-collect.

What it does **not** cost, contrary to a reasonable reading of the template: func submits the PipelineRun with no `serviceAccountName` at all, but the OpenShift Pipelines webhook defaults it to the namespace's `pipeline` ServiceAccount, which runs under `pipelines-scc`. It does not fall back to `default`.

### C3. Shipwright for builds, func for deploy

```mermaid
flowchart LR
  BE["faas-console-plugin<br/>creates one BuildRun per build"] -->|create| B["Build / BuildRun<br/>(Builds for OpenShift operator,<br/>current line 1.9.2)"]
  STORE[("source store<br/>per [section 4](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#4-part-1-scm-options) outcome")] -->|"git source type: URL + revision<br/>(bundle/local for opaque stores)"| B
  B -->|"executes as a TaskRun on"| TK["OpenShift Pipelines<br/>(hard prerequisite)"]
  TK -->|"push image"| R[("internal registry")]
  BE -->|"func deploy --image=<ref> --build=false<br/>(deploy-only, the image is already built)"| KSVC["Knative/KEDA Service"]
```

**Upside:** a supported Red Hat product rather than something we operate ourselves, rootless (no privileged SCC), with S2I and Buildah strategies covering our four runtimes. The S2I strategy builds from the same Red Hat s2i builder images, so its output stays UBI-based ([section 3](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#3-what-the-platform-constrains-and-what-it-does-not) of the main document). The Buildpacks strategy the product also ships uses upstream stacks and is not UBI-eligible. The model mirrors Pipeline and PipelineRun: a `Build` is the definition, a `BuildRun` is one execution, so the backend creates one BuildRun per build, and status comes off BuildRun conditions.

**What it needs:** two operators OCP does not install by default, the Builds operator and OpenShift Pipelines beneath it. That prerequisite is stated in the Builds CSV's prose but declares no `required` CRDs, so OLM installs Builds onto a Tekton-less cluster and the failure surfaces at the first BuildRun. Source arrives through the `Build` spec's source types, none of which is a bare-tar upload: git takes a URL and revision, so a served store feeds it unchanged, while bundle and local both route a tar through the registry, and local does it with the Shipwright CLI rather than an API call.

**Downside:** two, and both are structural. The strategies build the source as-is, skipping func's `func-scaffold` step, so the s2i-buildable layout would be ours to reproduce. And Shipwright's contract ends at the image, since a `BuildRun` succeeding means only that the image was pushed, so the backend still runs `func deploy` afterwards and build, deploy, the status watcher and the failure UX all split across two mechanisms. A custom strategy step could deploy instead, at the price of a deploy tool inside a build pod holding Knative access in the user's namespace, and "Succeeded" quietly meaning "deployed too".

### C4. Gitea or Forgejo Actions

```mermaid
flowchart LR
  BE["faas-console-plugin<br/>push on save"] -->|push| G[("Gitea (S4)<br/>repo + generated workflow")]
  G -->|"on: push"| WF["workflow run<br/>checkout, test, func deploy"]
  WF -->|runs on| RN["in-cluster runner<br/>registration token,<br/>registry and API reach"]
  WF -->|"KUBECONFIG secret,<br/>azure/k8s-set-context"| KSVC["Knative/KEDA Service"]
  WF -->|"push image"| R[("internal registry")]
```

**Upside:** the existing generated workflow runs unchanged on an in-cluster runner, so e2e executes a real build against the real workflow definition, answering the testability pain point directly.

**What it needs:** S4 as the store - and that is an assumption, not one pairing among many: a workflow-runner CI only makes sense when the source of truth is a forge, because the workflow file lives in the repo and the runner triggers off its push events. Under either [section 4](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#4-part-1-scm-options) finalist, S3 or S5, C4 does not exist: there is no repo to hold `.github/workflows/func-deploy.yaml` and no Actions-shaped API to trigger, so C4's availability rides entirely on [question 1](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#still-open) of the main document reviving S4. Plus runners: a registration token, and reach to the registry and API server.

**Downside:** it preserves the kubeconfig-in-a-secret pattern rather than removing it, since the workflow still authenticates via `azure/k8s-set-context`.

### C6. PipelinesAsCode

```mermaid
flowchart LR
  BE["faas-console-plugin<br/>ConfigurePAC at connect time"] -->|"writes .tekton/*.yaml<br/>plus a Repository CR"| G[("git provider<br/>GitHub, or the store-as-git")]
  G -->|"webhook: push<br/>(needs a Route and provider token)"| PAC["PipelinesAsCode<br/>(on top of OpenShift Pipelines)"]
  PAC -->|creates| TK["PipelineRun<br/>runs the repo's .tekton/pipeline.yaml<br/>(func's template, [section 3.1](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#31-how-source-reaches-a-build-and-what-actually-needs-a-git-url))"]
  G -.->|"fetch-src clones"| TK
  TK -->|"push image"| R[("internal registry")]
  TK -->|deploy| KSVC["Knative/KEDA Service"]
```

func's `ConfigurePAC` wires a repo to an existing PAC install, and it is first-class func functionality in the midstream we build against ([pipelines_pac_provider.go](https://github.com/openshift/functions/blob/af227cf13bfc/pkg/pipelines/tekton/pipelines_pac_provider.go#L27), exposed through `pkg/functions.Client.ConfigurePAC`, so the backend can call it in-process off the same import it already uses - no func binary needed for the configuration step). Its three scopes, per its own doc comment: locally (create the `.tekton` directory), on cluster (create `Repository`, `Secret` and PVC), and on the remote git repo (webhook). It does not install PAC or Pipelines, only configures them, which is why those remain prerequisites below. A push then rebuilds without the backend in the trigger path: an event, not a call per save. What executes is the `.tekton/pipeline.yaml` it writes into the repo: func's embedded template rendered as YAML, the five steps [section 3.1](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#31-how-source-reaches-a-build-and-what-actually-needs-a-git-url) of the main document inventories, including the deploy step, so one run covers build and deploy together. Source arrives by clone: the push webhook makes PAC create the PipelineRun, whose `fetch-src` step clones the triggering repo - so the store has to be a git provider PAC can receive webhooks from (the Route below is that webhook ingress), an opaque store cannot participate at all, and the pipeline definition lives in user-editable source *by design*, making [section 3.1](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#31-how-source-reaches-a-build-and-what-actually-needs-a-git-url)'s `.tekton/pipeline.yaml` escape hatch load-bearing here rather than an edge case.

**Upside:** event-driven rebuilds with nothing of ours in the trigger path, and the natural fit for externally-hosted repos later.

**What it needs:** PAC on top of OpenShift Pipelines, a webhook Route into the cluster, and a provider token per git host.

**Downside:** OpenShift Pipelines is a hard operator dependency, one OCP does not install by default and the product does not declare as an OLM dependency. On top of that, the Route and token add ingress surface and a per-provider configuration the backend would otherwise not own.

### C7. Build in-process in the plugin backend

```mermaid
flowchart LR
  subgraph P["faas-console-plugin pod, 2 replicas"]
    BE["request serving"]
    B["pkg/oci host builder<br/>daemonless, pure Go,<br/>go and python only"]
  end
  B -->|"push image"| R[("internal registry")]
  B -->|deploy| KSVC["Knative/KEDA Service"]
```

**Upside:** `pkg/oci` is daemonless pure Go - it pushes via `go-containerregistry`'s registry client ([pusher.go](https://github.com/openshift/functions/blob/af227cf13bfc/pkg/oci/pusher.go#L13-L19)), no daemon anywhere - so the backend could build and push with no pod at all: the theoretical floor on latency.

**Downside:** it cannot build node or quarkus at all - [`builder.go:37-40`](https://github.com/openshift/functions/blob/af227cf13bfc/pkg/oci/builder.go#L37-L40) registers exactly two language builders, so those runtimes error out before any build starts, which alone disqualifies C7 as a default before the isolation argument even applies. Covering them is G2's subject, and the two are not equally cheap: node is interpreted (source plus a node base image, no compilation step), while quarkus needs a JDK and a Maven build, deepening the toolchain problem below even if G2 lands. The toolchain requirements are already heavier than they look: the go builder execs `go build` with static-linking flags ([go_builder.go:95](https://github.com/openshift/functions/blob/af227cf13bfc/pkg/oci/go_builder.go#L95)), the python builder creates a venv and runs `pip install` ([python_builder.go:64-91](https://github.com/openshift/functions/blob/af227cf13bfc/pkg/oci/python_builder.go#L64-L91)), and the builder itself execs `git describe` for version stamping ([builder.go:751](https://github.com/openshift/functions/blob/af227cf13bfc/pkg/oci/builder.go#L751)) - so the backend image would carry go, python, pip and git. And even where it works, its output is not UBI-based by default, failing [section 3](2026-12-11-SRVOCF-1165-in-cluster-scm-and-ci-exploration.md#3-what-the-platform-constrains-and-what-it-does-not)'s supportability constraint: go builds from scratch (a static binary and nothing else), and python defaults to `python:X.Y-slim` from Docker Hub ([python_builder.go:23-37](https://github.com/openshift/functions/blob/af227cf13bfc/pkg/oci/python_builder.go#L23-L37)) - non-deterministic across build environments and a pull disconnected clusters cannot make - unless `baseImage` in func.yaml pins a UBI base. Also, builds would share the pod's CPU and memory with request serving, with no resource isolation and nothing metering a build per user: a pathological build OOMs its pod, and sustained or concurrent builds degrade serving across both replicas through OOM-kill restart loops. A separate goroutine changes none of that: it shares the process, the cgroup and the OOM boundary, and it puts user-influenced build steps in the same process context as the backend's credentials. Named to mark the edge of the trade space.
