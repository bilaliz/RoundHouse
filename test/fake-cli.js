'use strict';
// A stand-in for an engine program someone has on their computer, for "Add an engine" way 2: a command line with a
// "serve" command, like vLLM's or Kinetic's. It prints help and a version, and "serve" runs test/fake-engine.js.
// Usage: node test/fake-cli.js [--shape plain|two-ports|no-port] [--log FILE] <--help | --version | serve --help | serve …>
//   plain      serve takes --model PATH, --host, --port and --alias
//   two-ports  serve has --http-port and --api-port and no --port (only --api-port is the API's): the rules must ask
//   no-port    serve lists no port setting at all; it listens on 8099
//   launch     its server command is "launch" (like Strata's), listed after "pull"
// --log FILE: every run is written there (one line of arguments each), so a test can see what was run.
const fs = require('fs'), path = require('path');
let argv = process.argv.slice(2);
let shape = 'plain'; if (argv[0] === '--shape') { shape = argv[1]; argv = argv.slice(2); }
if (argv[0] === '--log') { fs.appendFileSync(argv[1], `${JSON.stringify(argv.slice(2))}\n`); argv = argv.slice(2); }

const SERVE_CMD = shape === 'launch' ? 'launch' : 'serve';
const TOP = `Usage: fake-cli [OPTIONS] <COMMAND>

Commands:
  pull    Download a model
  ${SERVE_CMD}   Serve OpenAI-compatible APIs for one model
  help    Print this message

Options:
  -h, --help     Print help
  -V, --version  Print version
`;
const PORTS = shape === 'two-ports' ? `  --http-port <N>    port for the web page (default 8080)
  --api-port <N>     port for the HTTP API (default 8081)` : shape === 'no-port' ? '' : '  --port <PORT>      port to listen on (default 8080)';
const SERVE = `Serve OpenAI-compatible APIs for one model

Usage: fake-cli ${SERVE_CMD} [OPTIONS]

Options:
  -m, --model <PATH>     a .gguf model file to load
  --host <HOST>          address to listen on (default 127.0.0.1)
${PORTS}
  --alias <NAME>         the model name the API reports
  --ctx-size <N>         context length in tokens (default 4096)
  --threads <N>          CPU threads (default 4)
  --no-browser           do not open the web page in a browser
  -h, --help             Print help
`;
if (argv[0] === '--version' || argv[0] === '-V') { console.log('fake-cli 1.2.3'); process.exit(0); }
if (argv[0] === 'pull' && argv.includes('--help')) { console.log('Download a model\n\nUsage: fake-cli pull <NAME>\n'); process.exit(0); }
if (argv[0] !== SERVE_CMD) { console.log(TOP); process.exit(argv[0] === '--help' || argv[0] === '-h' ? 0 : 2); }
if (argv.includes('--help') || argv.includes('-h')) { console.log(SERVE); process.exit(0); }

// serve: run the fake engine with what it was given; a port setting that is not the API's leaves it on its own default
const get = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const port = shape === 'two-ports' ? get('--api-port') : shape === 'no-port' ? null : get('--port');
process.argv = [process.argv[0], path.join(__dirname, 'fake-engine.js'),
  '--port', String(port || (shape === 'two-ports' ? 8081 : 8099)), '--host', get('--host') || '127.0.0.1', '--alias', get('--alias') || 'fake-cli-model', '--model', get('--model') || get('-m') || ''];
require('./fake-engine.js');
