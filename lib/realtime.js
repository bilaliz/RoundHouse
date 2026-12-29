'use strict';
// Live voice: ws://127.0.0.1:7777/v1/realtime?model=<name>, OpenAI's Realtime address. The connection is passed on to the
// running model as it is, both ways, so whatever an engine speaks there (turns, talking over it, tools) works. RoundHouse
// only decides who may connect and which model it is:
//   - a page of another website may not: browsers name it in Origin, and the answer is 403, as for every other address
//   - the key of RoundHouse, cookies and an app's own API key are never passed on
//   - the model named must run already; with one running model that talks live, no name is needed
const http = require('http');

const PATH = '/v1/realtime', MOST = 8;                       // connections at a time
const refuse = (socket, code, message, type = 'invalid_request_error') => {
  const body = JSON.stringify({ error: { message, type } });
  if (socket.writable) socket.end(`HTTP/1.1 ${code} ${http.STATUS_CODES[code]}\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`); else socket.destroy();
};

// deps: { hosts: () => [names], own: () => 'http://127.0.0.1:7777', crossSite, list: () => instances, talks: id => bool, started(seen), ended(seen) }
module.exports = deps => {
  let open = 0;
  return (req, socket, head) => {
    socket.on('error', () => {});                            // gone before it was answered
    let url; try { url = new URL(req.url, deps.own()); } catch { return refuse(socket, 400, 'That address is not valid.'); }
    if (!deps.hosts().includes(String(req.headers.host || '').split(':')[0])) return refuse(socket, 403, 'Forbidden');
    if (deps.crossSite(req, url)) return refuse(socket, 403, 'Connections from other websites are not accepted.', 'roundhouse_cross_site');
    if (url.pathname !== PATH || !/^websocket$/i.test(req.headers.upgrade || '') || !req.headers['sec-websocket-key']) return refuse(socket, 404, `Live connections are taken at ${PATH} only.`);
    if (open >= MOST) return refuse(socket, 429, `${MOST} live conversations are open already.`);
    const ready = deps.list().filter(i => i.status === 'ready' && i.kind !== 'service' && i.port), wanted = url.searchParams.get('model');
    const live = ready.filter(i => deps.talks(i.id));
    const target = wanted ? ready.find(i => i.alias === wanted) || ready.find(i => i.modelName === wanted) : live.length === 1 ? live[0] : null;
    if (!target) return refuse(socket, 503, wanted ? `No running model is named "${wanted}".` : live.length ? 'Several models talk live. Name one with ?model=.' : 'No model that talks live is running. Start one in RoundHouse first.', 'roundhouse_no_model');
    if (!deps.talks(target.id)) return refuse(socket, 400, `${target.modelName} does not talk live. Choose a model that hears and speaks: Live voice on the Models page.`);

    url.searchParams.delete('model');                        // the engine serves one model, and may know it by another name
    const headers = { Host: `127.0.0.1:${target.port}`, Connection: 'Upgrade', Upgrade: 'websocket' };
    for (const k of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions', 'user-agent']) if (req.headers[k]) headers[k] = req.headers[k];
    // apps in a browser put their key among the protocols ("openai-insecure-api-key.…"): only the plain name goes on
    if (String(req.headers['sec-websocket-protocol'] || '').split(',').some(p => p.trim() === 'realtime')) headers['sec-websocket-protocol'] = 'realtime';
    const seen = { shape: null, instance: target.id, engine: target.engine, model: target.modelName, alias: target.alias, modelId: null, path: PATH, method: 'GET', via: null, stream: true, startedAt: Date.now(), firstAt: null, endedAt: null, status: 0, usage: null, client: req.headers['user-agent'] || '', tried: [], fault: null, whole: false };
    open++; deps.started(seen);                              // so load on demand does not stop it while someone talks
    let over = false; const done = () => { if (over) return; over = true; open--; seen.endedAt = Date.now(); deps.ended(seen); };
    const up = http.request({ host: '127.0.0.1', port: target.port, path: url.pathname + url.search, headers });
    up.on('upgrade', (r, engine, first) => {
      seen.status = 200; seen.firstAt = Date.now();
      const h = Object.entries(r.headers).filter(([k]) => /^(upgrade|connection|sec-websocket-)/.test(k)).map(([k, v]) => `${k}: ${v}\r\n`).join('');
      if (!socket.writable) { engine.destroy(); return done(); }
      socket.write(`HTTP/1.1 101 Switching Protocols\r\n${h}\r\n`); if (first.length) socket.write(first); if (head.length) engine.write(head);
      for (const s of [socket, engine]) { s.setNoDelay(true); s.setTimeout(0); s.setKeepAlive(true, 30000); }
      engine.on('error', () => socket.destroy()); socket.on('error', () => engine.destroy());
      engine.pipe(socket); socket.pipe(engine);
      engine.on('close', () => { socket.end(); done(); }); socket.on('close', () => { engine.destroy(); done(); });
    });
    up.on('response', r => { seen.status = r.statusCode; r.resume(); refuse(socket, r.statusCode >= 400 ? r.statusCode : 502, `${target.modelName} does not take live conversations (it answered ${r.statusCode}).`, 'roundhouse_upstream'); done(); });
    up.on('error', () => { seen.status = 502; refuse(socket, 502, `${target.modelName} could not be reached.`, 'roundhouse_upstream'); done(); });
    socket.on('close', () => { if (!seen.firstAt) { up.destroy(); done(); } });
    up.end();
  };
};
module.exports.PATH = PATH;
