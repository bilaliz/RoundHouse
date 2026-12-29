// Reads the microphone in the browser's sound thread and hands it on in pieces of 2048 samples (public/features/assist.js, AX.mic).
// A file of its own, and not made by the page: the page may only run scripts that RoundHouse serves (its Content-Security-Policy).
class T extends AudioWorkletProcessor{constructor(){super();this.b=new Float32Array(2048);this.n=0}
    process(i){const c=i[0]&&i[0][0];if(c){for(let k=0;k<c.length;k++){this.b[this.n++]=c[k];if(this.n===2048){this.port.postMessage(this.b.slice(0));this.n=0}}}return true}}
    registerProcessor('sb-tap',T);
