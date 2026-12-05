// Unified llama.cpp cache across parallel slots, ordinary generation (no rollback), default f16 K/V,
// --ubatch-size 512 and compact SWA. Cache payload only, not peak process RAM.
// Semantics: ggml-org/llama.cpp@620d2225c: llama-kv-cache-iswa.cpp,
// llama-hparams.cpp::n_embd_r, llama-model.cpp::create_memory.
const valid = (n, max) => Number.isSafeInteger(n) && n >= 1 && n <= max;
const cells = n => Math.ceil(n / 256) * 256;

// context is TOTAL cells requested (llama-server --ctx-size), not context per slot.
export function estimateHybridCache(rawConfig, context, {slots=1}={}) {
  const c = rawConfig?.text_config ?? rawConfig;
  if (c?.model_type !== 'lfm3' || !valid(context, 2 ** 20) || !valid(slots,128) || slots>context) return null;
  const {layer_types:types, num_hidden_layers:layers, num_attention_heads:heads,
    num_key_value_heads:kvHeads, hidden_size:hidden, head_dim:width,
    sliding_window:window, conv_L_cache:kernel} = c;
  if (!valid(layers,1024) || !Array.isArray(types) || types.length !== layers ||
      !valid(heads,1024) || !valid(kvHeads,heads) || heads % kvHeads ||
      !valid(width,2048) || !valid(hidden,131072) || !valid(window,2 ** 24) || !valid(kernel,1024)) return null;
  let fullLayers=0, slidingLayers=0, convLayers=0;
  for (const type of types) {
    if (type === 'full_attention') fullLayers++;
    else if (type === 'sliding_attention') slidingLayers++;
    else if (type === 'conv') convLayers++;
    else return null;
  }
  if (!fullLayers || !slidingLayers || !convLayers) return null;
  const fullCells=cells(context), slidingCells=cells(Math.min(fullCells,window*slots + 512));
  const rowBytes=4*width*kvHeads; // f16 key and f16 value
  const fullBytes=fullCells*fullLayers*rowBytes, slidingBytes=slidingCells*slidingLayers*rowBytes;
  const kvBytes=fullBytes+slidingBytes;
  const recurrentBytes=4*convLayers*hidden*(kernel-1)*slots; // f32 past activations, independent of context
  const bytes=kvBytes+recurrentBytes;
  return Number.isSafeInteger(bytes) ? {bytes,kvBytes,recurrentBytes,fullBytes,slidingBytes,fullLayers,slidingLayers,convLayers,fullCells,slidingCells} : null;
}
