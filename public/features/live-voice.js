// A live conversation with a model that hears and speaks by itself, over /v1/realtime (lib/realtime.js): the microphone goes
// to it all the time, it decides when to answer, and stops when it is talked over. Chat (chat.js) shows it and keeps it.
//   SBLive.open({ model, instructions, language, turns, on }) -> { feed(samples, rate), close() }
// turns: the model waits to be told that the person has finished (llama.cpp). Then the pauses are heard here, and only what
// was said is sent, as 16-bit samples; else the model gets everything and decides for itself.
// on: state('listening' | 'hearing' | 'thinking' | 'speaking'), turn(id, sound), text(id, more), done(id, { cut }), ended(why)
// Sound goes out as 16 kHz floats and comes back as 16-bit samples at the rate each piece names (vLLM-Omni's duplex format).
(() => {
  const OUT = 16000, FRAME = 1280, KEEP = 60 * OUT;           // 80 ms at a time; the last minute is kept, for the turn's recording

  // Any rate to 16 kHz as it comes in, a piece at a time: each output sample is the mean of the input it covers.
  function shrink(rate) {
    const step = rate / OUT; let left = new Float32Array(0), at = 0;
    return more => {
      if (rate === OUT) return more;
      const all = new Float32Array(left.length + more.length); all.set(left); all.set(more, left.length); const out = [];
      while (at + step <= all.length) { let s = 0, n = 0; for (let k = Math.floor(at); k < at + step && k < all.length; k++) { s += all[k]; n++; } out.push(s / n); at += step; }
      const used = Math.floor(at); left = all.slice(used); at -= used; return Float32Array.from(out);
    };
  }
  const b64 = bytes => { let s = ''; for (let k = 0; k < bytes.length; k += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(k, k + 0x8000)); return btoa(s); };
  const samples = t => { const s = atob(t), n = s.length >> 1, out = new Float32Array(n); for (let k = 0; k < n; k++) { let v = s.charCodeAt(k * 2) | s.charCodeAt(k * 2 + 1) << 8; if (v > 32767) v -= 65536; out[k] = v / 32768; } return out; };

  // Plays pieces one after another without a gap; hush() ends it at once.
  function player(onQuiet) {
    let ac = null, next = 0; const on = new Set();
    return {
      add: (pcm, rate) => {
        if (!pcm.length) return; if (!ac) ac = new AudioContext(); if (ac.state === 'suspended') ac.resume().catch(() => {});
        const buf = ac.createBuffer(1, pcm.length, rate); buf.copyToChannel(pcm, 0); const src = ac.createBufferSource(); src.buffer = buf; src.connect(ac.destination);
        next = Math.max(next, ac.currentTime + 0.05); src.start(next); next += pcm.length / rate; on.add(src); src.onended = () => { on.delete(src); if (!on.size) onQuiet(); };
      },
      hush: () => { for (const s of on) { s.onended = null; try { s.stop(); } catch { /* ended */ } } const was = on.size; on.clear(); next = 0; if (was) onQuiet(); },
      busy: () => on.size > 0, close: () => { for (const s of on) s.onended = null; on.clear(); if (ac) ac.close().catch(() => {}); ac = null; },
    };
  }

  // Hears where someone begins and stops, in pieces of 80 ms: louder than the room for a moment; then a pause. The same
  // measure as the microphone's own (AX.mic). hard: louder and longer, while the model talks, so its own echo is not taken for a person.
  const PAUSE = 12, MOST = 45 * OUT / FRAME;                  // just under a second; the longest turn
  function ear() {
    let floor = 0.004, hits = 0, quiet = 0, long = 0, on = false;
    return (f, hard) => {
      let e = 0; for (let k = 0; k < f.length; k++) e += f[k] * f[k]; const rms = Math.sqrt(e / f.length); floor = rms < floor ? floor * 0.7 + rms * 0.3 : floor + (rms - floor) * (on ? 0.001 : 0.01);      // follows the room, hardly while someone speaks
      const loud = rms > Math.max(0.018, floor * 3.2);
      if (!on) { hits = loud ? hits + 1 : 0; if (hits < (hard ? 4 : 2)) return ''; on = true; quiet = long = 0; return 'began'; }
      quiet = loud ? 0 : quiet + 1; if (quiet < PAUSE && ++long < MOST) return ''; on = false; hits = 0; return 'ended';
    };
  }
  const pcm16 = f => { const o = new Uint8Array(f.length * 2), v = new DataView(o.buffer); for (let k = 0; k < f.length; k++) v.setInt16(k * 2, Math.max(-1, Math.min(1, f[k])) * 32767, true); return o; };

  function open({ model, instructions, language, turns, on }) {
    const ws = new WebSocket(`${location.origin.replace(/^http/, 'ws')}/v1/realtime?model=${encodeURIComponent(model)}`);
    let to16 = null, rateIn = 0, wait = [], waiting = 0, sent = 0, kept = [], keptLen = 0, over = false, ready = false;
    const listen = turns ? ear() : null, said = []; let before = [], asked = 0, rateOut = 24000;      // said: the recording of each turn asked about, until its answer begins
    let reply = null, hearing = false, from = null;          // reply: { id, open }: the answer being given; from: where the person began to speak
    const state = () => on.state(hearing ? 'hearing' : voice.busy() || (reply && reply.open && (!turns || reply.heard)) ? 'speaking' : asked || (reply && reply.open) ? 'thinking' : 'listening');
    const voice = player(() => { if (!over) state(); });
    const send = o => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
    const end = why => { if (over) return; over = true; voice.close(); try { if (!turns) send({ type: 'session.close' }); ws.close(); } catch { /* gone */ } on.ended(why || ''); };
    // the recording between two places, counted in samples since the start
    const cutOut = (a, b) => { const first = sent - keptLen, all = new Float32Array(keptLen); let at = 0; for (const k of kept) { all.set(k, at); at += k.length; } return all.slice(Math.max(0, a - first), Math.max(0, b - first)); };
    const finish = cut => { if (!reply || !reply.open) return; reply.open = false; on.done(reply.id, { cut }); };

    ws.onopen = () => { ready = true; if (turns) return send({ type: 'session.update', session: { type: 'realtime', audio: { input: { format: { type: 'audio/pcm', rate: OUT } } }, output_modalities: ['text', 'audio'], ...(instructions ? { instructions } : {}) } }); send({ type: 'session.update', session: { modalities: ['audio', 'text'], ...(instructions ? { instructions } : {}), input_audio_format: 'pcm_f32le', output_audio_format: 'pcm16', turn_detection: { type: 'server_vad' }, extra_body: { auto_response: true, language } } }); state(); };
    // ---- in turns ----
    const heard = m => {
      if (m.type === 'session.created' || m.type === 'session.updated') { const o = m.session && m.session.audio && m.session.audio.output; if (o && o.format && o.format.rate) rateOut = o.format.rate; state(); }
      else if (m.type === 'response.created') { asked = Math.max(0, asked - 1); reply = { id: m.response.id, open: true, heard: false }; on.turn(reply.id, said.shift() || null); if (hearing) finish(true); state(); }
      else if (!reply || !reply.open || (m.response_id || (m.response && m.response.id)) !== reply.id) { if (m.type === 'error') end((m.error && m.error.message) || 'The model reported an error.'); }      // the rest of an answer that was talked over
      else if (m.type === 'response.output_text.delta' || m.type === 'response.output_audio_transcript.delta') on.text(reply.id, m.delta || '');
      else if (m.type === 'response.output_audio.delta') { reply.heard = true; voice.add(samples(m.delta || ''), rateOut); state(); }
      else if (m.type === 'response.done') { finish(m.response.status === 'cancelled'); state(); }
    };
    const append = f => send({ type: 'input_audio_buffer.append', audio: b64(pcm16(f)) });
    // One piece of sound: kept until someone speaks, sent while they do, and the answer asked for when they pause.
    const hear = f => {
      const what = listen(f, voice.busy());
      if (what === 'began') {
        if (reply && reply.open) { send({ type: 'response.cancel' }); finish(true); } else if (asked) send({ type: 'response.cancel' });
        voice.hush(); hearing = true; from = Math.max(0, sent - (before.length + 1) * FRAME); for (const b of before) append(b); before = []; append(f); state();
      } else if (hearing) {
        append(f); if (what === 'ended') { hearing = false; said.push(cutOut(from, sent)); from = null; asked++; send({ type: 'response.create' }); state(); }
      } else { before.push(f); if (before.length > 6) before.shift(); }
    };
    ws.onclose = () => end(ready ? 'The model ended the conversation.' : 'The live conversation could not be opened. The Requests page says why.');
    ws.onmessage = e => {
      if (over) return; let m; try { m = JSON.parse(e.data); } catch { return; }
      if (turns) return heard(m);
      if (m.type === 'input_audio_buffer.speech_started') { hearing = true; if (from == null) from = Math.max(0, sent - OUT * 0.6); if (voice.busy() && !(reply && reply.open)) voice.hush(); state(); }      // it had said all of it already, so only the sound is left to stop
      else if (m.type === 'input_audio_buffer.speech_stopped') { hearing = false; state(); }
      else if (m.type === 'response.created') { finish(true); reply = { id: (m.response && m.response.id) || String(Date.now()), open: true }; on.turn(reply.id, from == null ? null : cutOut(from, sent)); from = null; hearing = false; state(); }
      else if (m.type === 'response.output_audio_transcript.delta' && reply && reply.open) on.text(reply.id, m.delta || '');
      else if (m.type === 'response.output_audio.delta' && reply && reply.open) { voice.add(samples(m.delta || ''), m.sample_rate_hz || 24000); state(); }
      else if (m.type === 'response.done') { const cut = !!(m.response && m.response.status === 'cancelled'); if (cut) voice.hush(); finish(cut); state(); }
      else if (m.type === 'error') end((m.error && m.error.message) || 'The model reported an error.');
    };
    return {
      feed: (pcm, rate) => {
        if (over) return; if (!to16 || rate !== rateIn) { to16 = shrink(rate); rateIn = rate; } wait.push(to16(pcm)); waiting += wait[wait.length - 1].length; if (waiting < FRAME) return;
        const all = new Float32Array(waiting); let at = 0; for (const w of wait) { all.set(w, at); at += w.length; } let k = 0;
        for (; k + FRAME <= all.length; k += FRAME) { const f = all.slice(k, k + FRAME); if (!ready) continue; if (!turns) send({ type: 'input_audio_buffer.append', audio: b64(new Uint8Array(f.buffer)), format: 'pcm_f32le', sample_rate_hz: OUT }); sent += FRAME; kept.push(f); keptLen += FRAME; while (keptLen - FRAME >= KEEP) { kept.shift(); keptLen -= FRAME; } if (turns) hear(f); }
        wait = [all.slice(k)]; waiting = wait[0].length;
      },
      hush: () => voice.hush(), close: () => end(''),
    };
  }
  window.SBLive = { open, shrink, samples };
})();
