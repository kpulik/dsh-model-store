# Model discovery and memory estimates

## LM Studio

LM Studio separates finding a repository, choosing a quantization and loading the resulting artifact. Its [`lms get` reference](https://lmstudio.ai/docs/cli/local-models/get) documents GGUF/MLX format filters, `@quantization` selection, staff picks and storage in the local model directory. [`lms load --estimate-only`](https://lmstudio.ai/docs/cli/local-models/load) runs a separate estimate for a local model without loading it. It considers context length, GPU offload, flash attention and vision support. These are documented behaviors, not a published estimation formula.

**Design choice:** show a repository first and its files second. Keep download size separate from memory needed for inference. Unlike LM Studio, this plugin estimates before download and has no runtime integration.

## Unsloth Studio

The [GGUF variant resolver](https://github.com/unslothai/unsloth/blob/d1e8050ec19dc96b1a8fa22ce7f70f57c4cc776b/studio/backend/hub/services/models/gguf_variants.py) distinguishes main GGUF variants from sidecars, tracks file requirements and knows about local cache state. Its [download service](https://github.com/unslothai/unsloth/blob/d1e8050ec19dc96b1a8fa22ce7f70f57c4cc776b/studio/backend/hub/services/models/downloads.py) scopes jobs by repo and variant and tracks progress for the selected files, not every quantization in the repository. Its [model picker fit verdicts](https://github.com/unslothai/unsloth/blob/d1e8050ec19dc96b1a8fa22ce7f70f57c4cc776b/studio/frontend/src/features/model-picker/components/model-selector/fit-verdict.ts) distinguish a tight fit, exceeding a configured VRAM budget, and a model requiring offload. Exceeding VRAM is not necessarily a refusal to run.

**Design choice:** download a specific file, not an entire repository. Offer root-level GGUFs with a declared size and LFS SHA-256. Omit known projectors, adapters, numbered shards and other helper names rather than pretending to assemble all dependencies. Filename filtering is not a runtime compatibility test. This plugin does not reproduce Studio's multi-file plans or GPU placement engine.

## What the public management code actually does

| Primary source (commit-pinned) | Observed behavior | Implication here |
| --- | --- | --- |
| [LM Studio CLI: `get`](https://github.com/lmstudio-ai/lms/blob/f2451dca8413d4ed67cb2e8ec82a545d77499ed8/src/subcommands/get.ts) | The planner distinguishes already-owned options from variants still available for download. Confirmation can download, reopen variant selection, or cancel. A plan with no download action exits without starting the transfer. | Show which exact variants are already in the library. Make the confirmation identify the specific file and disk cost; do not start a download just because a user opened the model. |
| [LM Studio JS SDK: download option](https://github.com/lmstudio-ai/lmstudio.js/blob/7112fd7df9565950ab0f4419cb1dd31927cc74f7/packages/lms-client/src/repository/ModelSearchResultDownloadOption.ts) | A selectable option carries its quantization, byte size, compatibility type, optional fit estimate and recommendation. The client opens a `downloadModel` channel and handles progress, start of finalization and success separately. An abort sends `cancel` on that channel. | A byte counter is not a verification result. Show a model as saved only when the Host confirms completion. The SDK forwards a fit estimate; this file does not expose the backend's estimating algorithm or prove cancellation keeps a partial file. |
| [Unsloth Studio: cached model deletion](https://github.com/unslothai/unsloth/blob/d1e8050ec19dc96b1a8fa22ce7f70f57c4cc776b/studio/backend/hub/services/models/deletion.py) | Per-variant deletion counts references from other snapshots before reclaiming blobs. It checks whether a blob belongs to the repo and whether the `blobs` folder itself resolves outside that repo. Repo-wide deletion is a separate operation that can purge partial state. | Delete only the selected managed artifact or discard the selected partial transfer. The plugin has its own store: it needs neither a Hugging Face cache sweep nor removal of a publisher's whole repository. Keep unrelated files untouched. |

These observations are from public source, not from inspection of LM Studio's desktop UI or proprietary backend. The plugin neither requires these applications nor claims identical runtime behavior. In particular, showing a transfer's bytes and letting a user pause it are separate from permanently discarding those bytes.

## Hugging Face and the fit policy

The [Hub API](https://huggingface.co/docs/hub/api) supplies GGUF-tagged search results and repository metadata. [Hub downloads](https://huggingface.co/docs/huggingface_hub/guides/download) support pinning a revision by full commit hash. File SHA-256 verifies agreement with the Hub listing; it is not a signature from a trusted publisher. No repository Python or chat template is executed.

The estimator in [catalog.js](../catalog.js) uses the GGUF file size as a weight proxy, adds a heuristic runtime allowance, and estimates one sequence of FP16 keys and values for supported uniform-attention language models. For those models, KV bytes are `context × layers × KV heads × head dimension × 2 (key/value) × 2 (FP16 bytes)`. Dimensions come from sanitized config metadata; a declared upstream base config is an optional hint and may drift. If the config is inaccessible or the architecture is unsupported, the displayed amount excludes KV and is labeled partial. Do not interpret it as the memory needed for a complete load.

Fit labels compare that projection against host capacity after an OS reserve. Apple Silicon uses one unified pool, never RAM plus the same bytes again as VRAM. Other machines get a system-RAM estimate only. Runtime, OS memory pressure, discrete GPU offload, batch size, cache precision, sliding windows and vision inputs can change actual usage. The estimator is a comparison aid, not a load guarantee or a performance benchmark.
