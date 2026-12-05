// Only Qwen's original switchable dense instruction checkpoints, not Qwen3-Base,
// Thinking/Instruct-2507, derivatives or models that merely carry a reasoning tag.
export function supportsReasoningMode(job) {
  const cfg=job?.cacheConfig ?? job?.runConfig;
  return cfg?.model_type==='qwen3' && /^Qwen\/Qwen3-(?:0\.6|1\.7|4|8|14|32)B(?:-GGUF)?$/i.test(job?.repo ?? '');
}

// A documented *soft* switch for this family, not a backend token budget. Only
// the backend request gets the suffix; never rewrite the user's chat history.
export function applyReasoningMode(messages, mode) {
  if (mode!=='think' && mode!=='no-think') return messages;
  const i=messages.findLastIndex(m=>m.role==='user');
  if(i<0 || typeof messages[i].content!=='string') return messages;
  return messages.with(i,{...messages[i],content:messages[i].content+(mode==='think'?'\n/think':'\n/no_think')});
}
