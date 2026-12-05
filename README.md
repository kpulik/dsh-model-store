# Model store for DeepSeek Harness

Find a public GGUF model on Hugging Face, compare its downloadable variants against the memory on the computer running Harness, and keep verified files in a local library. No Hugging Face login, paid API or separate daemon is required.

## Install

Paste this request into DeepSeek Harness in a session with plugin management enabled:

```text
Install the DSH plugin from https://github.com/kpulik/dsh-model-store.git
```

Or clone the repository and use **Plugins > Add plugin** with the absolute path to the checkout. Local directory installs link the checkout, so keep it in place. Like other DSH plugins, the store runs on the Host and is enabled across the profile. Only install plugins from sources you trust.

To upgrade, finish or pause any active transfers, then ask Harness to remove the `dsh-model-store` **plugin bundle** and install it again from the same URL. The model library is separate from the plugin package and stays on disk.

## Find and download a model

1. Open **Model store** in the sidebar. Search by model or publisher, or paste a Hugging Face model page URL. Discover opens on Trending, ranked by Hugging Face rather than total downloads. You can switch to downloads, likes or latest update.
2. Select a repository to read its publisher's model card alongside the results, or follow the link to the original on Hugging Face. Use the variant picker to compare file sizes and estimated runtime memory at your intended context length. A smaller download is not necessarily a better model or a guarantee it will run.
3. Choose a file and confirm the download. Pause and resume from the store. A completed entry shows the local file path.
4. Open that GGUF in your preferred inference runtime. Downloading it does **not** launch a server, change your provider, or make it the active chat model in Harness.

## Manage the local library

- **Keep a transfer for later:** pause it. Resume uses the existing partial file if the Hub supports a range request. An interrupted transfer never counts as an installed model.
- **Abandon a transfer:** discard it instead. Review the selected file and confirm to stop the transfer and remove its saved partial bytes.
- **Reclaim space:** in the library, choose a downloaded model and confirm deletion. This permanently removes that local copy, not the Hugging Face repository, a different variant or files managed by another application. Download it again if you change your mind.
- **Use a file elsewhere:** copy its path into your inference runtime. The path is on the Harness host, not necessarily the device showing this page.

**Upgrading from 0.1:** completed models stay in the library. Some older partial downloads have no file-identity record. If the store refuses to resume or discard one, move the indicated partial file aside yourself and retry. The store will not guess whether it owns a replacement file.

## What to expect

- **Memory estimates are planning aids.** The store estimates weights and runtime memory for one model, not throughput or compatibility. Available memory changes as other apps run. A discrete GPU's VRAM is not interchangeable with system RAM. When the cache layout is unknown, a size-based estimate can qualify as likely only with substantial room left over. These estimates are marked provisional. A fit label is not a promise that the runtime supports the model or its requested context.
- **Public standalone GGUF weights only.** Complete multi-part GGUF variants are shown with their combined size and memory estimate, but must be obtained from the Hub. The store does not download shards, private or gated files, MLX directories, adapters or projector companions. Check the model card and its license before use.
- **Data stays on the Host.** Searches and model/file requests go to Hugging Face and its file CDN. Model files are stored under `~/.dsh-model-store/models` on the computer running Harness, which can be different from the computer running your browser. Disabling the plugin does not delete those files.
- **Downloads pin a revision.** A partial download is not a completed model. Downloads are checked against the Hub's SHA-256 before they enter the library. This detects corruption; it is not an endorsement of the publisher.

[Design sources: LM Studio, Unsloth and Hugging Face](docs/research.md).
