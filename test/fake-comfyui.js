'use strict';
// A stand-in for ComfyUI (engine spec section 30), with the routes and shapes of ComfyUI 0.48.2's server.py, so tests can
// drive the ComfyUI plug-in without a real ComfyUI. Usage: node test/fake-comfyui.js --port N [--gguf] [--no-node CLASS]
//   GET  /system_stats                 { system: { comfyui_version }, devices }
//   GET  /models, /models/<folder>     its folders, and the files in each (POST /debug/files changes them)
//   GET  /object_info[/<class>]        the stock nodes the shipped templates use (and UnetLoaderGGUF with --gguf)
//   POST /prompt                       { prompt, client_id, prompt_id }: checked as ComfyUI does (missing node, a value not in
//                                      a list), queued, run one at a time with a progress message per step on /ws
//   GET  /queue, /history, /history/<id>, /view (a 2 x 2 PNG)
//   POST /interrupt { prompt_id }, /queue { delete | clear }, /free, /history { clear | delete }
//   GET  /ws?clientId=…                a WebSocket: status, execution_start, executing, progress, execution_success
//   GET  /debug/calls                  every POST it was sent, in order
//   POST /debug/hold { on }            while on, a running job stops before its last step until /debug/release
//   POST /debug/own { running }        queues a job of "the person's own" (another client id), running or waiting
//   POST /debug/fail { node }          the next job fails at that node with an error, as a real exception would
//   POST /debug/refuse { class }       /prompt answers as if that node class were missing (a custom node not installed)
const http = require('http');
const crypto = require('crypto');
const zlib = require('zlib');

const arg = (name, dflt) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : dflt; };
const PORT = +arg('port', 8188); const GGUF = process.argv.includes('--gguf'); const NO_NODE = arg('no-node', '');
const STEP_MS = +arg('step-ms', 2);

const files = {
  checkpoints: ['v1-5-pruned-emaonly.safetensors', 'sd_xl_base_1.0.safetensors', 'mystery-video-model.safetensors'],
  diffusion_models: ['flux1-dev-fp8.safetensors', 'wan2.2_t2v_14B.safetensors', 'qwen_image_fp8.safetensors'],
  text_encoders: ['clip_l.safetensors', 't5xxl_fp8_e4m3fn.safetensors', 'umt5_xxl_fp8.safetensors'],
  vae: ['ae.safetensors', 'wan_2.1_vae.safetensors'],
  loras: ['some-lora.safetensors'],
};
if (GGUF) files.unet_gguf = ['flux1-schnell-Q4_K_S.gguf'];
const folders = () => ['checkpoints', 'configs', 'loras', 'vae', 'text_encoders', 'diffusion_models', 'clip_vision', 'embeddings', 'upscale_models', ...(GGUF ? ['unet_gguf', 'clip_gguf'] : [])];

const combo = list => [list.slice(), {}];
const INT = (d, min = 0, max = 0xffffffffffffffff) => ['INT', { default: d, min, max }];
const FLOAT = (d, min = 0, max = 100) => ['FLOAT', { default: d, min, max }];
const SAMPLERS = ['euler', 'euler_ancestral', 'res_multistep', 'dpmpp_2m', 'uni_pc'], SCHEDULERS = ['normal', 'simple', 'karras'];
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom....isommp41', 'latin1'), Buffer.alloc(64, 7)]);
const CUSTOM = process.argv.includes('--custom');           // with a node that is somebody else's program
// the video nodes, with the inputs ComfyUI 0.49.0's comfy_extras declare (nodes_wan, nodes_lt, nodes_lt_audio, nodes_video…)
const SIZE_ = { width: INT(768, 16, 16384), height: INT(512, 16, 16384), length: INT(97, 1, 16384), batch_size: INT(1, 1, 4096) };
const node = (required, output, optional) => ({ input: { required, ...(optional ? { optional } : {}) }, output, python_module: 'comfy_extras.nodes_video' });
const videoNodes = () => ({
  ModelSamplingSD3: node({ model: ['MODEL'], shift: FLOAT(3) }, ['MODEL']),
  Wan22ImageToVideoLatent: node({ vae: ['VAE'], ...SIZE_ }, ['LATENT'], { start_image: ['IMAGE'] }),
  WanImageToVideo: node({ positive: ['CONDITIONING'], negative: ['CONDITIONING'], vae: ['VAE'], ...SIZE_ }, ['CONDITIONING', 'CONDITIONING', 'LATENT'], { clip_vision_output: ['CLIP_VISION_OUTPUT'], start_image: ['IMAGE'] }),
  EmptyHunyuanLatentVideo: node(SIZE_, ['LATENT']), EmptyLTXVLatentVideo: node(SIZE_, ['LATENT']),
  KSamplerAdvanced: node({ model: ['MODEL'], add_noise: combo(['enable', 'disable']), noise_seed: INT(0), steps: INT(20, 1, 10000), cfg: FLOAT(8), sampler_name: combo(SAMPLERS), scheduler: combo(SCHEDULERS), positive: ['CONDITIONING'], negative: ['CONDITIONING'], latent_image: ['LATENT'], start_at_step: INT(0, 0, 10000), end_at_step: INT(10000, 0, 10000), return_with_leftover_noise: combo(['disable', 'enable']) }, ['LATENT']),
  LTXVImgToVideo: node({ positive: ['CONDITIONING'], negative: ['CONDITIONING'], vae: ['VAE'], image: ['IMAGE'], ...SIZE_, strength: FLOAT(1, 0, 1) }, ['CONDITIONING', 'CONDITIONING', 'LATENT']),
  LTXVConditioning: node({ positive: ['CONDITIONING'], negative: ['CONDITIONING'], frame_rate: FLOAT(25, 0, 1000) }, ['CONDITIONING', 'CONDITIONING']),
  LTXVScheduler: node({ steps: INT(20, 1, 10000), max_shift: FLOAT(2.05), base_shift: FLOAT(0.95), stretch: ['BOOLEAN', { default: true }], terminal: FLOAT(0.1, 0, 0.99) }, ['SIGMAS'], { latent: ['LATENT'] }),
  SamplerCustom: node({ model: ['MODEL'], add_noise: ['BOOLEAN', {}], noise_seed: INT(0), cfg: FLOAT(8), positive: ['CONDITIONING'], negative: ['CONDITIONING'], sampler: ['SAMPLER'], sigmas: ['SIGMAS'], latent_image: ['LATENT'] }, ['LATENT', 'LATENT']),
  SamplerCustomAdvanced: node({ noise: ['NOISE'], guider: ['GUIDER'], sampler: ['SAMPLER'], sigmas: ['SIGMAS'], latent_image: ['LATENT'] }, ['LATENT', 'LATENT']),
  KSamplerSelect: node({ sampler_name: ['COMBO', { options: SAMPLERS }] }, ['SAMPLER']), RandomNoise: node({ noise_seed: INT(0) }, ['NOISE']), ManualSigmas: node({ sigmas: ['STRING', {}] }, ['SIGMAS']),
  LTXVDualCFGGuider: node({ model: ['MODEL'], positive: ['CONDITIONING'], negative: ['CONDITIONING'], video_cfg: FLOAT(3), audio_cfg: FLOAT(7) }, ['GUIDER']),
  LTXVConcatAVLatent: node({ video_latent: ['LATENT'], audio_latent: ['LATENT'] }, ['LATENT']), LTXVSeparateAVLatent: node({ av_latent: ['LATENT'] }, ['LATENT', 'LATENT']),
  LTXVEmptyLatentAudio: node({ frames_number: INT(97, 1, 1000), frame_rate: ['FLOAT,INT', {}], batch_size: INT(1, 1, 4096), audio_vae: ['VAE'] }, ['LATENT']), LTXVAudioVAEDecode: node({ samples: ['LATENT'], audio_vae: ['VAE'] }, ['AUDIO']),
  LTXVImgToVideoInplace: node({ vae: ['VAE'], image: ['IMAGE'], latent: ['LATENT'], strength: FLOAT(1, 0, 1), bypass: ['BOOLEAN', {}] }, ['LATENT']), LTXVPreprocess: node({ image: ['IMAGE'], img_compression: INT(35, 0, 100) }, ['IMAGE']),
  LatentUpscaleModelLoader: node({ model_name: ['COMBO', { options: files.latent_upscale_models || [] }] }, ['LATENT_UPSCALE_MODEL']), LTXVLatentUpsampler: node({ samples: ['LATENT'], upscale_model: ['LATENT_UPSCALE_MODEL'], vae: ['VAE'] }, ['LATENT']),
  ResizeImageMaskNode: node({ input: ['COMFY_MATCHTYPE_V3', {}], resize_type: ['COMFY_DYNAMICCOMBO_V3', { options: [] }], scale_method: ['COMBO', { options: ['nearest-exact', 'bilinear', 'area', 'bicubic', 'lanczos'] }] }, ['IMAGE']),
  VAEDecodeTiled: node({ samples: ['LATENT'], vae: ['VAE'], tile_size: INT(512), overlap: INT(64), temporal_size: INT(64), temporal_overlap: INT(8) }, ['IMAGE']),
  PrimitiveInt: node({ value: ['INT', {}] }, ['INT']), ComfyMathExpression: node({ expression: ['STRING', {}], values: ['COMFY_AUTOGROW_V3', {}] }, ['FLOAT', 'INT', 'BOOLEAN']),
  CreateVideo: node({ images: ['IMAGE'], fps: FLOAT(30, 1, 120) }, ['VIDEO'], { audio: ['AUDIO'] }),
  SaveVideo: node({ video: ['VIDEO'], filename_prefix: ['STRING', {}], format: ['COMFY_DYNAMICCOMBO_V3', { options: [] }] }, ['VIDEO'], { codec: ['COMFY_DYNAMICCOMBO_V3', { options: [] }] }),
});
const nodes = () => ({
  ...videoNodes(),
  LoadImage: { input: { required: { image: [['example.png'], { image_upload: true }] } }, output: ['IMAGE', 'MASK'] },
  VAEEncode: { input: { required: { pixels: ['IMAGE'], vae: ['VAE'] } }, output: ['LATENT'] },
  ...(CUSTOM ? { FancySharpen: { input: { required: { image: ['IMAGE'], strength: FLOAT(1, 0, 10) } }, output: ['IMAGE'], python_module: 'custom_nodes.fancy-pack' } } : {}),
  CheckpointLoaderSimple: { input: { required: { ckpt_name: combo(files.checkpoints) } }, output: ['MODEL', 'CLIP', 'VAE'] },
  CLIPTextEncode: { input: { required: { text: ['STRING', { multiline: true }], clip: ['CLIP'] } }, output: ['CONDITIONING'] },
  EmptyLatentImage: { input: { required: { width: INT(512, 16, 16384), height: INT(512, 16, 16384), batch_size: INT(1, 1, 4096) } }, output: ['LATENT'] },
  EmptySD3LatentImage: { input: { required: { width: INT(1024, 16, 16384), height: INT(1024, 16, 16384), batch_size: INT(1, 1, 4096) } }, output: ['LATENT'] },
  KSampler: { input: { required: { model: ['MODEL'], seed: INT(0), steps: INT(20, 1, 10000), cfg: FLOAT(8), sampler_name: combo(SAMPLERS), scheduler: combo(SCHEDULERS), positive: ['CONDITIONING'], negative: ['CONDITIONING'], latent_image: ['LATENT'], denoise: FLOAT(1, 0, 1) } }, output: ['LATENT'] },
  VAEDecode: { input: { required: { samples: ['LATENT'], vae: ['VAE'] } }, output: ['IMAGE'] },
  SaveImage: { input: { required: { images: ['IMAGE'], filename_prefix: ['STRING', { default: 'ComfyUI' }] } }, output: [], output_node: true },
  UNETLoader: { input: { required: { unet_name: combo(files.diffusion_models), weight_dtype: combo(['default', 'fp8_e4m3fn']) } }, output: ['MODEL'] },
  DualCLIPLoader: { input: { required: { clip_name1: combo(files.text_encoders), clip_name2: combo(files.text_encoders), type: combo(['sdxl', 'sd3', 'flux', 'hunyuan_video']) }, optional: { device: combo(['default', 'cpu']) } }, output: ['CLIP'] },
  CLIPLoader: { input: { required: { clip_name: combo(files.text_encoders), type: combo(['stable_diffusion', 'wan', 'qwen_image', 'lumina2', 'ltxv']) }, optional: { device: combo(['default', 'cpu']) } }, output: ['CLIP'] },
  VAELoader: { input: { required: { vae_name: combo(files.vae) } }, output: ['VAE'] },
  ConditioningZeroOut: { input: { required: { conditioning: ['CONDITIONING'] } }, output: ['CONDITIONING'] },
  ModelSamplingAuraFlow: { input: { required: { model: ['MODEL'], shift: FLOAT(1.73, 0, 100) } }, output: ['MODEL'] },
  ...(GGUF ? { UnetLoaderGGUF: { input: { required: { unet_name: combo(files.unet_gguf) } }, output: ['MODEL'] } } : {}),
});
const info = () => { const n = nodes(); for (const k of Object.keys(n)) n[k].python_module ||= 'nodes'; if (NO_NODE) delete n[NO_NODE]; return n; };

// a 2 x 2 PNG, made here so nothing is read from disk
function png() {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td)); return Buffer.concat([len, td, crc]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(2, 0); ihdr.writeUInt32BE(2, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 0]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PNG = png();

const calls = []; const history = {}; const pending = []; let running = null; let number = 0;
let hold = false; let release = null; let failNode = null; let refuse = '';
const sockets = new Map();                                 // clientId -> socket
function wsSend(cid, type, data) {
  const s = cid && sockets.get(cid); if (!s) return;
  const p = Buffer.from(JSON.stringify({ type, data }));
  const head = p.length < 126 ? Buffer.from([0x81, p.length]) : p.length < 65536 ? Buffer.from([0x81, 126, p.length >> 8, p.length & 255]) : (() => { const b = Buffer.alloc(10); b[0] = 0x81; b[1] = 127; b.writeBigUInt64BE(BigInt(p.length), 2); return b; })();
  try { s.write(Buffer.concat([head, p])); } catch { /* gone */ }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function validate(prompt) {
  const ni = info(); if (refuse) delete ni[refuse]; const nodeErrors = {};
  for (const [id, n] of Object.entries(prompt)) {
    if (!ni[n.class_type]) return { error: { type: 'missing_node_type', message: `Node '${n.class_type}' not found. The custom node may not be installed.`, details: `Node ID '#${id}'`, extra_info: { node_id: id, class_type: n.class_type, node_title: n.class_type } }, node_errors: {} };
    const req = ni[n.class_type].input.required || {};
    for (const [k, spec] of Object.entries(req)) {
      const v = n.inputs[k];
      if (v === undefined && !Object.keys(n.inputs).some(x => x.startsWith(`${k}.`))) { (nodeErrors[id] ||= { errors: [], dependent_outputs: [], class_type: n.class_type }).errors.push({ type: 'required_input_missing', message: 'Required input is missing', details: k, extra_info: { input_name: k } }); continue; }
      if (v === undefined) continue;
      if (Array.isArray(spec[0]) && !Array.isArray(v) && !(spec[1] || {}).image_upload && !spec[0].includes(v)) (nodeErrors[id] ||= { errors: [], dependent_outputs: [], class_type: n.class_type }).errors.push({ type: 'value_not_in_list', message: 'Value not in list', details: `${k}: '${v}' not in list`, extra_info: { input_name: k, input_config: null, received_value: v } });
    }
  }
  if (Object.keys(nodeErrors).length) return { error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation', details: '', extra_info: {} }, node_errors: nodeErrors };
  return null;
}

function next() {
  if (running || !pending.length) return;
  running = pending.shift();
  const [, id, prompt, extra] = running; const cid = extra.client_id;
  const messages = [['execution_start', { prompt_id: id, timestamp: Date.now() }]];
  wsSend(cid, 'execution_start', { prompt_id: id });
  const ks = Object.entries(prompt).find(([, n]) => /^(KSampler|SamplerCustom)/.test(n.class_type));
  const steps = ks ? Math.min(+ks[1].inputs.steps || 1, 50) : 1;
  const save = Object.entries(prompt).find(([, n]) => /^Save(Image|Video)$/.test(n.class_type)); const video = save && save[1].class_type === 'SaveVideo';
  const latent = Object.values(prompt).find(n => /EmptyLatentImage|EmptySD3LatentImage/.test(n.class_type));
  const count = latent ? +latent.inputs.batch_size || 1 : 1;
  let step = 0; running.interrupted = false;
  const finish = (status, outputs) => {
    history[id] = { prompt: running, outputs, status: { status_str: status, completed: status === 'success', messages }, meta: {} };
    wsSend(cid, 'executing', { node: null, prompt_id: id });
    if (status === 'success') wsSend(cid, 'execution_success', { prompt_id: id });
    running = null; release = null; setImmediate(next);
  };
  const tick = () => {
    if (!running || running[1] !== id) return;
    if (running.interrupted) { messages.push(['execution_interrupted', { prompt_id: id, node_id: ks && ks[0], node_type: 'KSampler', executed: [] }]); return finish('error', {}); }
    if (failNode && step === 1) {
      const n = prompt[failNode]; const node = failNode; failNode = null;
      const msg = { prompt_id: id, node_id: node, node_type: n ? n.class_type : 'Unknown', exception_message: 'Allocation on device would exceed allowed memory. (out of memory)\n', exception_type: 'torch.OutOfMemoryError', traceback: [] };
      messages.push(['execution_error', msg]); wsSend(cid, 'execution_error', msg); return finish('error', {});
    }
    if (step >= steps - 1 && hold && !running.released) { release = () => { running.released = true; tick(); }; return; }
    if (step >= steps) {
      const images = Array.from({ length: count }, (_, k) => ({ filename: `${video ? 'video' : 'picture'}_${String(++number).padStart(5, '0')}_${video ? '.mp4' : `${k}.png`}`, subfolder: 'RoundHouse', type: 'output' }));
      return finish('success', save ? { [save[0]]: { images, ...(video ? { animated: [true] } : {}) } } : {});
    }
    step++; wsSend(cid, 'executing', { node: ks ? ks[0] : null, prompt_id: id }); wsSend(cid, 'progress', { value: step, max: steps, prompt_id: id, node: ks ? ks[0] : null });
    setTimeout(tick, STEP_MS);
  };
  setTimeout(tick, STEP_MS);
}

const send = (res, code, obj) => { const s = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(s); };
const server = http.createServer((req, res) => {
  const chunks = []; req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const u = new URL(req.url, 'http://x'); const p = u.pathname;
    let body = {};
    if (p === '/upload/image') {
      const raw = Buffer.concat(chunks).toString('latin1'); const field = n => (raw.match(new RegExp(`name="${n}"\\r\\n\\r\\n([^\\r]*)`)) || [])[1]; const name = (raw.match(/filename="([^"]+)"/) || [])[1];
      calls.push({ path: p, body: { name, subfolder: field('subfolder'), type: field('type'), overwrite: field('overwrite') } });
      return send(res, 200, { name, subfolder: field('subfolder'), type: field('type') });
    }
    if (req.method === 'POST') { try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { return send(res, 400, { error: 'bad json' }); } if (!p.startsWith('/debug/')) calls.push({ path: p, body }); }
    if (p === '/system_stats') return send(res, 200, { system: { os: 'nt', comfyui_version: '0.48.2-fake', python_version: '3.12', embedded_python: false }, devices: [{ name: 'fake', type: 'cuda', vram_total: 8e9, vram_free: 6e9 }] });
    if (p === '/models') return send(res, 200, folders());
    if (p.startsWith('/models/')) { const f = decodeURIComponent(p.slice(8)); return folders().includes(f) ? send(res, 200, files[f] || []) : (res.writeHead(404), res.end()); }
    if (p === '/object_info') return send(res, 200, info());
    if (p.startsWith('/object_info/')) { const c = decodeURIComponent(p.slice(13)); const ni = info(); return send(res, 200, ni[c] ? { [c]: ni[c] } : {}); }
    if (p === '/queue' && req.method === 'GET') return send(res, 200, { queue_running: running ? [running.slice(0, 5)] : [], queue_pending: pending.map(x => x.slice(0, 5)) });
    if (p === '/history' && req.method === 'GET') { const max = +u.searchParams.get('max_items') || 0; const keys = Object.keys(history); return send(res, 200, Object.fromEntries((max ? keys.slice(-max) : keys).map(k => [k, history[k]]))); }
    if (p.startsWith('/history/')) { const id = p.slice(9); return send(res, 200, history[id] ? { [id]: history[id] } : {}); }
    if (p === '/view') { if (!u.searchParams.get('filename')) { res.writeHead(400); return res.end(); } if (/\.mp4$/.test(u.searchParams.get('filename'))) { res.writeHead(200, { 'Content-Type': 'video/mp4' }); return res.end(MP4); } res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(PNG); }
    if (p === '/prompt' && req.method === 'POST') {
      if (!body.prompt) return send(res, 400, { error: { type: 'no_prompt', message: 'No prompt provided' }, node_errors: {} });
      const id = body.prompt_id == null ? crypto.randomUUID() : body.prompt_id;
      if (!UUID.test(id)) return send(res, 400, { error: { type: 'invalid_prompt_id', message: 'prompt_id must be a valid UUID' }, node_errors: {} });
      const bad = validate(body.prompt); if (bad) return send(res, 400, bad);
      const n = ++number; pending.push([n, id, body.prompt, { client_id: body.client_id || '' }, []]); setImmediate(next);
      return send(res, 200, { prompt_id: id, number: n, node_errors: {} });
    }
    if (p === '/interrupt' && req.method === 'POST') { if (running && (!body.prompt_id || running[1] === body.prompt_id)) { running.interrupted = true; if (release) { const r = release; release = null; running.released = true; setImmediate(r); } } return send(res, 200, {}); }
    if (p === '/queue' && req.method === 'POST') { if (body.clear) pending.length = 0; for (const d of body.delete || []) { const k = pending.findIndex(x => x[1] === d); if (k >= 0) pending.splice(k, 1); } return send(res, 200, {}); }
    if (p === '/free' && req.method === 'POST') return send(res, 200, {});
    if (p === '/history' && req.method === 'POST') return send(res, 200, {});
    if (p === '/debug/calls') return send(res, 200, { calls, pending: pending.map(x => x[1]), running: running && running[1] });
    if (p === '/debug/argv') return send(res, 200, { argv: process.argv.slice(2) });
    if (p === '/internal/folder_paths') return send(res, 200, process.env.FAKE_COMFY_FOLDERS ? JSON.parse(process.env.FAKE_COMFY_FOLDERS) : {});
    if (p === '/debug/hold') { hold = !!body.on; if (!hold && release) { const r = release; release = null; r(); } return send(res, 200, { ok: true }); }
    if (p === '/debug/release') { if (release) { const r = release; release = null; r(); } return send(res, 200, { ok: true, released: true }); }
    if (p === '/debug/own') { const id = crypto.randomUUID(); const wf = { 1: { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: files.checkpoints[0] } }, 2: { class_type: 'KSampler', inputs: { steps: 3 } } }; pending.push([++number, id, wf, { client_id: 'the-person' }, []]); if (!body.wait) setImmediate(next); return send(res, 200, { id }); }
    if (p === '/debug/refuse') { refuse = String(body.class || ''); return send(res, 200, { ok: true }); }
    if (p === '/debug/fail') { failNode = String(body.node); return send(res, 200, { ok: true }); }
    if (p === '/debug/files') { files[body.folder] = body.files; return send(res, 200, { ok: true }); }
    if (p === '/debug/running') return send(res, 200, { running: running && running[1], waiting: !!release });
    send(res, 404, { error: `not found: ${p}` });
  });
});
server.on('upgrade', (req, socket) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname !== '/ws') { socket.destroy(); return; }
  const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const cid = u.searchParams.get('clientId') || crypto.randomUUID();
  sockets.set(cid, socket);
  socket.on('data', d => { if ((d[0] & 0x0f) === 8) { try { socket.end(Buffer.from([0x88, 0])); } catch { /* gone */ } } });
  socket.on('close', () => { if (sockets.get(cid) === socket) sockets.delete(cid); }); socket.on('error', () => {});
  wsSend(cid, 'status', { status: { exec_info: { queue_remaining: pending.length } }, sid: cid });
});
// As the main.py of RoundHouse's own copy (spec section 35): --help prints ComfyUI's, --port and --listen are where it
// answers, and its files are the ones in the folders its extra model paths file names. GET /debug/argv gives its command.
function asOwn() {
  const fs = require('fs'), path = require('path');
  if (process.argv.includes('--help')) { process.stdout.write(fs.readFileSync(path.join(__dirname, 'fixtures', 'comfyui', 'help-from-source-0.49.0.txt'), 'utf8')); return; }
  for (const k of Object.keys(files)) files[k] = [];
  for (const l of fs.readFileSync(arg('extra-model-paths-config'), 'utf8').split('\n')) {
    const m = l.match(/^  (\w+): (".*")$/); if (!m) continue;
    let names = []; try { names = fs.readdirSync(JSON.parse(m[2])); } catch { /* gone */ }
    files[m[1]] = [...new Set([...(files[m[1]] || []), ...names.filter(n => n.endsWith('.safetensors'))])];
  }
  server.listen(PORT, arg('listen', '127.0.0.1'), () => console.log(`To see the GUI go to: http://127.0.0.1:${PORT}`));
}
// Required by a unit test it only gives its node descriptions (what /object_info answers) and its files.
if (require.main === module) {
  server.listen(PORT, '127.0.0.1', () => console.log(`fake ComfyUI listening on http://127.0.0.1:${PORT}`));
  process.on('SIGTERM', () => process.exit(0));
}
module.exports = { nodes, files, PNG, MP4, asOwn };
