// What may be named in public, in one place: the app checks a row against these lists before it leaves the computer, and
// the community site is built with the same lists, so neither can show a name the other would refuse.
'use strict';

// Publishers whose repos are public and do not name a private person's own work.
const KNOWN_PUBLISHERS = new Set(['bartowski', 'unsloth', 'lmstudio-community', 'thebloke', 'mradermacher', 'quantfactory', 'ggml-org', 'qwen', 'meta-llama',
  'mistralai', 'google', 'microsoft', 'deepseek-ai', 'nvidia', 'openai', 'ibm-granite', 'allenai', 'huggingfacetb', 'nousresearch', 'tiiuae', '01-ai', 'thudm',
  'zai-org', 'moonshotai', 'baidu', 'tencent', 'stabilityai', 'black-forest-labs', 'second-state', 'nomic-ai', 'baai', 'intfloat', 'sentence-transformers',
  'alibaba-nlp', 'jinaai', 'liquidai', 'coherelabs', 'cohereforai', 'amd', 'apple', 'facebook', 'openbmb', 'internlm', 'mlx-community', 'ollama', 'xai-org',
  'minimaxai', 'stepfun-ai', 'swiss-ai', 'servicenow-ai', 'arcee-ai', 'gpustack', 'ggerganov']);

// A released graphics card, and names that are not one.
const FAMILY = /\b(RTX|GTX|TITAN|Quadro|Tesla|Radeon|Instinct|Arc|Iris|UHD Graphics|Apple M\d|GH200|GB\d{2,3}|DGX|[ABHL]\d{2,3}[A-Z]?|V100|P100|T4)\b/i;
const NOT_RELEASED = /graphics device|engineering|sample|unknown|generic|basic (display|render)|microsoft|virtual|llvmpipe|swiftshader/i;

module.exports = { KNOWN_PUBLISHERS, FAMILY, NOT_RELEASED };
