# Model store for DeepSeek Harness

Find a public GGUF, MLX or Safetensors model on Hugging Face, compare its downloadable variants against the memory on the computer running Harness, and keep verified files in a local library. No Hugging Face login, paid API or separate daemon is required.

## Install

Paste this request into DeepSeek Harness in a session with plugin management enabled:

```text
Install the DSH plugin from https://github.com/kpulik/dsh-model-store.git
```

Or clone the repository and use **Plugins > Add plugin** with the absolute path to the checkout. Local directory installs link the checkout, so keep it in place. Like other DSH plugins, the store runs on the Host and is enabled across the profile. Only install plugins from sources you trust.

**Plugin updates:** While the plugin is enabled and Harness is open, the Host checks this repository’s `main` branch daily. It never installs a plugin update in the background. In **Settings → Models → Model Store updates**, choose **Check now**, review the commit, then confirm the update or reinstall. Pause transfers and stop inference first. Harness manages the package change; on versions that refuse an in-place reinstall, copy the pinned Git spec shown before removing and re-adding the **plugin bundle** in Plugins. A linked development checkout is never overwritten. Models, paused transfers, download locations and per-model settings live outside the bundle; do not remove the model library when upgrading.

## Find and download a model

1. Open **Model store** in the sidebar. Search by model or publisher, or paste a Hugging Face model page URL. Discover opens on Trending, ranked by Hugging Face rather than total downloads. You can switch to downloads, likes or latest update. After submitting a search, open **Recent searches** to run it again or choose **Clear search history**. The store keeps the ten most recent distinct searches in this browser, not in your Harness chats. Typing, changing filters and opening Trending don’t add entries.
2. Filter by format, advertised capability, parameter count, context or uploader. Turn on **Likely fits only** beside the format buttons to keep repositories with a verified downloadable variant in the selected format that is estimated to fit this Host’s memory at 4,096 tokens. The first filtered search can take longer because it checks pinned file listings, not parameter counts. A result is a memory estimate, not a promise that the backend can run it. Context and capability filters refine a bounded set of Hub results, not every repository on the Hub. Select a repository to read its publisher's model card alongside the results, or follow the link to the original on Hugging Face. Benchmark tables render inline, including common publisher HTML tables. Opening a card automatically shows its supported Hugging Face images, including charts and banners. Search results do not preload every card’s media. Mixed Markdown and static HTML, including headings, quoted tips and inline code, render without running publisher JavaScript. Interactive embeds do not load; external badges can show their linked text instead. Use the variant picker to compare file sizes and estimated runtime memory at your intended context length. A smaller download is not necessarily a better model or a guarantee it will run.
3. Choose a file, review the download method, and confirm. You can keep browsing. The collapsible bottom-right panel follows active downloads across Harness, with percentage, speed and estimated time remaining once enough bytes have arrived. A completed entry under **On device** shows the local file path.
4. Choose **Open in chat** on the downloaded model. Harness verifies the file again, loads it on this machine and opens a new conversation with that exact model selected under **Local**. Send your message in the ordinary Harness composer. Your existing chats and default provider stay unchanged.

### Choosing a download method

**Auto** tries native Xet for eligible weight files and switches to HTTPS if Xet is unavailable, stalls or fails. **HTTPS** uses the ordinary Hub download endpoint and supports range resume for GGUF. **Xet** explicitly requests native reconstruction for Xet-backed weights; it does not silently switch protocols on failure. Small Git-tracked snapshot files use HTTPS in every mode. Both paths check the pinned size and hash before adding anything to the library.

HTTPS needs no setup. Native Xet needs a compatible `hf-xet` Python package on the Host. To use a dedicated environment on macOS or Linux, place its interpreter at `~/.dsh-model-store/runtimes/xet/bin/python3`; the store can also discover compatible existing installations. Downloading a model never installs Xet, and no Hugging Face account is needed. Xet stages the current file before verification, so it can need up to one extra file’s worth of disk space. For a partially downloaded GGUF, Auto prefers HTTPS range resume rather than reconstructing the whole file.

### Runtime updates

In **Settings → Models**, runtime updates are separate from updates to the Model Store plugin. While Harness is open, the store checks installed versions against the official llama.cpp GitHub release and PyPI package versions at startup and about once a day. The check sends package names, not model names, paths or conversation data. You can also check manually. An unknown version means it could not be compared, not that it is up to date.

By default these checks only report updates. Homebrew, system Python and environments you supply are never upgraded in place. For a working **MLX**, **Safetensors** or **Xet** installation, you can opt into a private managed copy for that runtime. The first copy can require several GB of downloads and disk space. When idle, the store creates a separate virtual environment, installs wheels from PyPI, checks dependency versions and runs the backend's compatibility test. Only a passing copy becomes the runtime for new work. If a wheel is unavailable, dependencies conflict, or validation fails, the existing runtime stays selected. Disabling automatic updates keeps the last working copy. Update `llama-server` and the base Python interpreter yourself; this feature does not manage them.

For disk safety the store retains at most three private generations per backend and never automatically deletes an old one that another process might be using. If the panel reports that limit, quit **all** Harness instances, open `~/.dsh-model-store/managed-runtimes/<kind>/active.json`, and preserve both that file and the generation it names. Move only an inactive `gen-*` directory whose `managed.json` identifies the same kind and generation out of that folder, then reopen Harness and check again. If an interrupted update leaves a lock, first quit all instances and confirm no update is running; remove only the empty `stage.lock` directory for that backend. Leave user-supplied `runtimes/` environments alone.

### Choosing where downloads go

In **Settings → Models → Download location**, enter an existing, writable absolute folder on the computer running Harness. The store creates its own `dsh-model-store` subfolder there and uses it for new files. It won’t adopt a pre-existing subfolder with that name or follow a symlink. **Use default folder** switches future downloads back without moving or erasing anything. Existing models and paused jobs stay in their original locations. Reconnect a missing external drive before starting a brand-new download so the store can check for existing copies.

### Running a local chat

**GGUF:** Local chat requires a current [llama.cpp](https://github.com/ggml-org/llama.cpp) `llama-server` on the Harness host. On macOS with Homebrew, install it once with `brew install llama.cpp`. On Linux, install it at `/usr/local/bin/llama-server` or `/usr/bin/llama-server`. Windows can browse and download, but this local backend requires Unix. The store never installs or upgrades llama.cpp, runs model publisher code, or needs a provider API key.

In the chat model picker, choose **Local** and select a downloaded chat model, even if it’s stopped. Selecting a model uses no inference memory. Sending a message starts that exact model with its saved run settings (or defaults); a loading bar appears in chat during verification and startup. Once loaded, the same model can answer later messages without reloading. Sending to a different model replaces the idle one. A second send won’t interrupt an active local turn; wait for it to finish and retry. **Stop** releases the runtime without removing the download or conversation. To resume a stopped conversation, send another message. If a runtime is missing or memory protection blocks startup, you get an error, not a cloud fallback. Embedding, transcription and download-only entries are not chat choices.

**MLX:** Requires Apple silicon and a trusted Python environment with `mlx-lm` and `tokenizers`. **Safetensors:** Uses a trusted Python environment with `torch`, `transformers`, `safetensors` and `tokenizers` for CPU inference. Use **Check runtimes** to check available installations. To supply an environment, place its interpreter at `~/.dsh-model-store/runtimes/mlx/bin/python3` or `~/.dsh-model-store/runtimes/safetensors/bin/python3`. Missing runtimes require manual setup. Chat requires a compatible architecture and fast tokenizer. A `.safetensors` suffix alone is not enough. MLX weights also use that container; the store distinguishes MLX layouts from Transformers layouts.

**Qwen4:** The official [35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B) and [FP8](https://huggingface.co/Qwen/Qwen4-35B-A3B-FP8) tensor snapshots are download-only on the tested runtimes. Their reviewed revisions link to a pinned [community GGUF conversion](https://huggingface.co/bartowski/Qwen4-35B-A3B-GGUF/tree/beca70cfdea28322e3ed11e224848936fb0ccfc6). Inspect the sizes before downloading; even the smallest standalone weight exceeds the planning budget on a 24 GiB Mac. A small `qwen4exp` fixture exercised native token evaluation, not full 35B chat. The plugin does not install publisher tokenizer code.

**Looped GGUF:** Select the standalone expanded weight, for example the [LFM3 loop-8-11 variant](https://huggingface.co/vaultpls/LFM3-1.7B-Looped/tree/898081572c621e7490f9bbc215bad16113a59fe0/gguf). Its extra layers are baked into the file; there is no runtime loop-count setting. Use a llama.cpp build that supports the underlying architecture. The companion DSpark drafter is not a standalone chat model.

**Run settings:** The launch estimate checks current memory headroom, your protection level and the draft settings. A result can change before you send; the runtime checks again before loading. Use the sliders to set context length, maximum reply tokens, temperature, top-p and top-k. The context range respects the selected model’s verified limit when available and the local runtime ceiling. GGUF also exposes GPU layers and CPU threads. Original switchable [Qwen3 instruction models](https://huggingface.co/Qwen/Qwen3-0.6B) from Qwen have a reasoning dropdown: keep the model default, request thinking, or request a direct answer. These are prompt preferences, not a guaranteed reasoning-token budget. You can launch with a one-time override, save settings for that library entry, or reset them. Stop the running model before applying a different load configuration.

**Temporary chat** is separate from the normal saved Harness chat. Messages are not written to Harness session history; closing the store chat clears them. See [privacy, sidebar Browser and workspace Files](docs/chat-capabilities.md) for the boundaries.

### What can I do with a downloaded model?

**On device** separates host RAM, free disk space, and runtime readiness. The actions on a downloaded model come from its local metadata, not just the publisher’s tags. The runtime still verifies compatibility at load.

| Model | Action |
| --- | --- |
| Supported GGUF, MLX and Transformers text models | Start a saved or temporary text chat. Use an instruction-tuned model for conversation. |
| Supported LLaVA Safetensors (CLIP + Llama) | In a saved native chat, attach one PNG, JPEG or WebP per request (up to 1 MiB and 4 megapixels). The answer is text. |
| Pooled embedding GGUF | Enter text in On device to compute a vector locally with `llama-embedding` (512-token context). |
| Supported single-file Whisper Safetensors | Select a 16 kHz mono PCM16 WAV up to 30 seconds and choose Transcribe. No microphone access is needed. |

Structured reasoning is displayed separately only if the backend returns it. Video input, audio synthesis, arbitrary model tools, image generation and video generation are not available. Downloaded weights never select a cloud fallback.

**Memory protection** is under **On device → Local runtime**. Choose **Strict** to keep more memory free and stop sooner under pressure, **Balanced** (default) for the usual checks, or **Advisory** to try a load even when the estimate exceeds available RAM. Advisory can cause heavy swapping or make your machine unresponsive. All levels retain critical-pressure stops, file verification and disk checks. The choice is saved on the host and applies to the next local run, not a worker already running. No level is a hard OS memory cap.

**Downloading is separate from running.** You can download a verified variant even when its estimated memory exceeds your RAM. Turn off **Likely fits only** if you enabled that filter. You still need enough free disk. Snapshots marked **Download only** can be stored and copied, but the store cannot run them.

## Manage the local library

- **Keep a transfer for later:** pause it. For GGUF, resume uses the existing partial file if the Hub supports a range request. Snapshot resume reuses verified whole files and restarts an interrupted file. An interrupted transfer never counts as an installed model.
- **Abandon a transfer:** choose **Cancel download** in the progress panel, or discard an incomplete transfer from **On device**. Confirmation stops the writer and removes that transfer’s partial files; no second cleanup step is needed. Cancel cannot delete a completed model.
- **Reclaim space:** in the library, choose a downloaded model and confirm deletion. This permanently removes that local copy, not the Hugging Face repository, a different variant or files managed by another application. Download it again if you change your mind.
- **Use a file elsewhere:** copy its path into your inference runtime. The path is on the Harness host, not necessarily the device showing this page.

**Upgrading from 0.1:** completed models stay in the library. Some older partial downloads have no file-identity record. If the store refuses to resume or discard one, move the indicated partial file aside yourself and retry. The store will not guess whether it owns a replacement file.

## What to expect

- **Memory estimates are planning aids.** The store estimates weights and runtime memory for one model, not throughput or compatibility. Available memory changes as other apps run. A discrete GPU's VRAM is not interchangeable with system RAM. For supported GGUF architectures, the estimate uses the requested context, one slot, and FP16 keys and values. LFM3 estimates account separately for full attention, sliding attention and fixed convolution state. If the cache layout is unknown, the store shows no numeric cache or total and does not mark it as likely to fit. File size and the runtime overhead estimate are shown separately. A fit label is not a promise that the runtime supports the model or its requested context.
- **Public model repositories only.** Complete multi-part GGUF variants are shown with their combined size and memory estimate, but must be obtained from the Hub. MLX and Safetensors use complete root-level, pinned snapshots: configuration, tokenizer assets and verified standalone or indexed weights. Standalone GGUF files can also live in subdirectories. Private/gated models, nested tensor snapshots and adapters are not supported. An execution copy temporarily needs additional disk space about the size of the snapshot. Check the model card and its license before use.
- **Data stays on the Host.** Searches and model/file requests go to Hugging Face and its file CDN. Daily plugin update checks go to GitHub. By default, GGUF files and tensor snapshots are stored under `~/.dsh-model-store/models` and `~/.dsh-model-store/snapshots` respectively on the computer running Harness, which can be different from the computer running your browser. Disabling the plugin does not delete those files.
- **Downloads pin a revision.** A partial download is not a completed model. Weights are checked against the Hub's SHA-256 and snapshot sidecars against their pinned LFS or Git object ID before they enter the library. This detects corruption; it is not an endorsement of the publisher.

[Design sources: LM Studio, Unsloth and Hugging Face](docs/research.md).
