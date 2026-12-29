'use strict';
// Leaves a note of where this RoundHouse is, for the small programs that plugins for coding tools bring along
// (integrations/shared/roundhouse-mcp.js): they are copied into the tool's own folder and could not find it otherwise.
// where.json in the data folder: { root, node, version, port, pid }. Nothing secret is in it. Written at each start and
// when the port changes (pid: lib/installed.js asks whether it still runs), once the address answers, so a copy that could not start never takes the note over.
const fs = require('fs');
const path = require('path');
const { VERSION } = require('../version');

module.exports = ctx => {
  const write = () => {
    const file = path.join(ctx.DATA, 'where.json'), part = `${file}.${process.pid}.new`;
    try {
      fs.writeFileSync(part, `${JSON.stringify({ root: ctx.ROOT, node: process.execPath, version: VERSION, port: ctx.PORT, pid: process.pid }, null, 2)}\n`);
      fs.renameSync(part, file);
    } catch (e) { try { fs.unlinkSync(part); } catch { /* not written */ } console.error(`Where RoundHouse is could not be written down: ${e.message}`); }
  };
  return { ready: write, moved: write };                    // moved: the port was changed in Settings
};
