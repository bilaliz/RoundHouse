'use strict';
// Groups a long flat list of start settings by meaning (spec section 26), for a program whose help has no sections of
// its own: Basalt lists 180 settings in one row. Only the option's "section" changes; no option is left out, and one that
// fits nowhere goes to Other. A help with sections of its own keeps them.
const GROUPS = ['Memory and cache', 'Graphics cards', 'Context and batching', 'Answers', 'Speculative decoding', 'Pictures, sound and video', 'Server and network', 'Logging and measuring', 'Other'];
const [MEMORY, GPU, CONTEXT, ANSWERS, SPEC, MEDIA, SERVER, LOG, OTHER] = GROUPS;
const FEW = 12;                                              // a list this short is easier to read as it is

// Tried in order on the setting's name (without dashes, "_" as "-"); the first that fits wins.
const NAMES = [
  [OTHER, /^(help|version|config|model|model-path|model-dir|models-dir|threads|lora|lora-scaled|fast-cpu|cpu-frac|preset)$/],
  [SPEC, /(^|-)(spec|speculative|draft|drafter|drafting|mtp|dmtp|eagle|medusa|lookahead|ngram|dspark|dflash)(-|$)|^draft|suffix-draft/],
  [MEDIA, /(^|-)(vision|image|images|video|audio|media|mm|mmproj|multimodal|picture|speech|voice|voices|tts|stt|whisper|vae|clip|t5xxl|lora-image|sampler-image|diffusion|controlnet|wav|language)(-|$)|^sd/],
  [LOG, /(^|-)(log|logs|logging|verbose|verbosity|debug|trace|stats|timing|timings|profile|profiling|metrics|dump|perf|measure|warnings|telemetry|otlp|bench|quiet|ppl|graph-only|gpu-only-full|gpu-stages|request-lines|totals|cost)(-|$)/],
  [SERVER, /(^|-)(host|port|cors|origin|origins|api-key|api-keys|key-file|ssl|tls|cert|web|webui|ui|allowed|payload|session|sessions|queue|timeout|url|path-prefix|prefix-path|headers|auth|token-file|http|https|root-path|served-model-name|alias|lazy|sleep|loaded-models|health|unload|keep-alive|ollama|stall-seconds|router|slots-endpoint|props|stall|idle)(-|$)/],
  [ANSWERS, /(^|-)(temp|temperature|top-?[pkna]|min-p|typical|typical-p|tfs|xtc|dynatemp|smoothing|mirostat|dry|penalty|seed|samplers?|sampling|grammar|gbnf|json|jinja|template|chat|reasoning|think|thinking|effort|budget-tokens|stop|eos|predict|max-new|max-tokens|greedy|logit|logits|tool|tools|toolcall|call|answer|system-prompt|steering|control-vector|cvec|script-filter|ignore-eos)(-|$)|^n-predict$/],
  [CONTEXT, /(^|-)(ctx|context|batch|ubatch|chunk|chunked|prefill|parallel|running|seqs|rope|yarn|prompt-split|prompt-skip|concurrent|concurrency|max-model-len|max-seq-len|seq|short-read|sequences|contextsize|keep|shift)(-|$)|^c$|^np$/],
  [GPU, /(^|-)(gpus?|ngl|device|devices|cuda|vulkan|rocm|metal|vram|peer|tensor-split|split-mode|main-gpu|offload|layers|tensor-parallel|pipeline-parallel|expert-cache|experts?|n-cpu-moe|cpu-moe|adapt)(-|$)/],
  [MEMORY, /(^|-)(cache|kv|kvcache|ram|mmap|mlock|memory|mem|swap|numa|disk|pool|resident|arena|reserve|checkpoint|checkpoints|conversation|park|direct-io|ple|swa)(-|$)|cache/],
];
// Then on the first words of its description, for names that say nothing by themselves ("--pd", "--tier").
const WORDS = [
  [SPEC, /\b(draft(er|s)?|speculative|speculation)\b/i],
  [MEDIA, /\b(images?|pictures?|videos?|audio|speech|vision)\b/i],
  [LOG, /\b(logs?|logging|print|diagnostics?|trace|metrics|profil(e|ing)|measure)\b/i],
  [SERVER, /\b(listen|server|requests? from|http|address|port|api key|browser|origin)\b/i],
  [ANSWERS, /\b(sampling|temperature|tokens to generate|chat template|reasoning|thinking|tool calls?|penalt(y|ies))\b/i],
  [GPU, /\b(gpus?|graphics cards?|vram|cuda|devices?)\b/i],
  [MEMORY, /\b(kv|cache|ram|memory|disk|mmap)\b/i],
  [CONTEXT, /\b(context|batch|prompts?)\b/i],
];
const norm = f => String(f || '').replace(/^-+/, '').replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase().replace(/_/g, '-').replace(/^no-/, '');

function groupOf(o) {
  for (const n of [o.flag, ...(o.aliases || []).filter(a => /^--/.test(a))].map(norm)) for (const [g, re] of NAMES) if (re.test(n)) return g;
  const text = String(o.desc || '').slice(0, 160);
  for (const [g, re] of WORDS) if (re.test(text)) return g;
  return OTHER;
}
// options as the window gets them: the same options, each with its section, in the groups' order when they were flat.
function group(options) {
  const list = options || [];
  if (list.length <= FEW || new Set(list.filter(o => !o.unconfirmed).map(o => o.section || 'General')).size > 1) return list;
  const made = list.map(o => ({ ...o, section: groupOf(o) }));
  return GROUPS.flatMap(g => made.filter(o => o.section === g));
}

module.exports = { GROUPS, groupOf, group };
