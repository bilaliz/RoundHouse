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

// The words a card's name is made of. FAMILY alone would let any sentence through that has "RTX 1" somewhere in it, so
// every word of a name (split at spaces, brackets and dashes) must be one of these.
const CARD_WORD = /^(RTX|GTX|GT|TITAN|Quadro|Tesla|Radeon|Instinct|Arc|Iris|Xe|UHD|HD|Graphics|Apple|DGX|Spark|RX|WX|Pro|Vega|VII|FE|Ti|Super|Laptop|Mobile|GPU|Max|Q|with|Design|Ultra|Ada|Generation|Blackwell|Workstation|Server|Edition|SE|Pascal|Xp|X|XT|XTX|GRE|D|LHR|MIG|OAM|PCIe|NVL|SXM\d?|HBM\d?e?|\d{1,3}GB|\d{1,4}[A-Z]{0,2}|(RTX|GTX|GT|RX|W|MI|HD|A|B|H|L|T|P|V|K|M|GB|GH|E)\d{1,4}[A-Z]{0,2})$/i;

module.exports = { KNOWN_PUBLISHERS, FAMILY, NOT_RELEASED, CARD_WORD };
