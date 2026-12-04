# Model store for DeepSeek Harness

Find a public GGUF model on Hugging Face, compare its downloadable variants against the memory on the computer running Harness, and keep verified files in a local library. No Hugging Face login, paid API or separate daemon is required.

## Install

Paste this request into DeepSeek Harness in a session with plugin management enabled:

```text
Install the DSH plugin from https://github.com/kpulik/dsh-model-store.git
```

Or clone the repository and use **Plugins > Add plugin** with the absolute path to the checkout. Local directory installs link the checkout, so keep it in place. Like other DSH plugins, the store runs on the Host and is enabled across the profile. Only install plugins from sources you trust.

## Find and download a model

1. Open **Model store** in the sidebar. Search by a model or publisher name.
2. Select a repository. Compare file sizes and estimated runtime memory at your intended context length. A smaller download is not necessarily a better model or a guarantee it will run.
3. Choose a file and confirm the download. Pause and resume from the store. A completed entry shows the local file path.
4. Open that GGUF in your preferred inference runtime. Downloading it does **not** launch a server, change your provider, or make it the active chat model in Harness.

## What to expect

- **Memory estimates are planning aids.** The store estimates weights and runtime memory for one model, not throughput or compatibility. Available memory changes as other apps run. A discrete GPU's VRAM is not interchangeable with system RAM. When architecture data is missing, treat the estimate as uncertain.
- **Public standalone GGUF weights only.** No private or gated downloads, MLX directories, multi-file shards, adapters or projector companions. Check the model card and its license before use.
- **Data stays on the Host.** Searches and model/file requests go to Hugging Face and its file CDN. Model files are stored under `~/.dsh-model-store/models` on the computer running Harness, which can be different from the computer running your browser. Disabling the plugin does not delete those files.
- **Downloads pin a revision.** A partial download is not a completed model. Downloads are checked against the Hub's SHA-256 before they enter the library. This detects corruption; it is not an endorsement of the publisher.

[Design sources: LM Studio, Unsloth and Hugging Face](docs/research.md).
