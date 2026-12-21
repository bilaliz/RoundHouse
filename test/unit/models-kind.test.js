'use strict';
// What kind of model the library takes a folder or file for (lib/models.js): a Hugging Face folder's own metadata first
// (the model card's pipeline_tag, sentence-transformers' files, the architecture), its name only when it says nothing.
// The folders in test/fixtures/library/kinds hold the real metadata files of each kind, with empty weights.
require('../setup');
const assert = require('node:assert');
const path = require('path');
const { scan } = require('../../lib/models');

const os = require('os'), fs = require('fs');
const FIXTURE = path.join(__dirname, '..', 'fixtures', 'library', 'kinds');
// The same checks run on the fixture where the checkout is, and on a copy kept under folders named like picture-tool
// folders (comfyui, clip): folders above the model folder the person added never decide a model's kind.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-kinds-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const COPY = path.join(tmp, 'comfyui', 'clip', 'library');
fs.cpSync(FIXTURE, COPY, { recursive: true });
for (const [where, ROOT] of [['in the checkout', FIXTURE], ['under folders named comfyui and clip', COPY]]) {
  const lib = scan([ROOT], ['gguf', 'safetensors']).models;
  const kind = name => { const m = lib.find(x => x.name === name); assert.ok(m, `${name} is in the library`); return m.category; };
  const test = (title, fn) => require('node:test')(`${title} (${where})`, fn);

  test('rerankers are embedding-kind models, from their card, their cross-encoder config, a one-output classifier or their name', () => {
    assert.strictEqual(kind('mxbai-rerank-large-v2'), 'embedding', 'pipeline_tag: text-ranking, though it is a Qwen2ForCausalLM');
    assert.strictEqual(lib.find(x => x.name === 'mxbai-rerank-large-v2').meta.task, 'text-ranking');
    assert.strictEqual(kind('ms-marco-MiniLM-L6-v2'), 'embedding', 'sentence-transformers cross-encoder ("sentence_transformers" in config.json)');
    assert.strictEqual(kind('ms-marco-TinyBERT-L2-v2'), 'embedding', 'a cross-encoder whose name says nothing');
    assert.strictEqual(kind('monoelectra-base'), 'embedding', 'ElectraForSequenceClassification with num_labels 1, the name says nothing');
    assert.strictEqual(kind('jina-reranker-v2-base-multilingual'), 'embedding', 'XLMRobertaForSequenceClassification with one label');
    assert.strictEqual(kind('Qwen3-Reranker-0.6B'), 'embedding', 'no metadata says so: the name');
    assert.strictEqual(kind('colbertv2.0'), 'embedding', 'HF_ColBERT');
    assert.strictEqual(kind('jina-reranker-v1-tiny-en-Q8_0'), 'embedding', 'a GGUF reranker, by its name');
  });

  test('embedding models without "bge" or "embed" in the name are known by their files or their architecture', () => {
    assert.strictEqual(kind('stella_en_400M_v5'), 'embedding', 'modules.json');
    assert.strictEqual(kind('UAE-Large-V1'), 'embedding', 'BertModel, an encoder with no head');
  });

  test('chat models stay chat: a name that merely contains "rank", a card that says text-generation, a classifier with several labels', () => {
    assert.strictEqual(kind('Llama-3-Frankenrank-8B'), 'chat');
    assert.strictEqual(kind('Embedded-Helper-7B'), 'chat', 'its card says text-generation, whatever its name says');
    assert.strictEqual(lib.find(x => x.name === 'Embedded-Helper-7B').meta.task, 'text-generation');
    assert.notStrictEqual(kind('twitter-roberta-sentiment'), 'embedding', 'three labels: a classifier, not a reranker');
    assert.strictEqual(kind('Qwen3-8B'), 'chat');
  });
}
