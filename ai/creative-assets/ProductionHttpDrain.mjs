import {createServer} from 'node:http';

// Own only the listener lifecycle. Preserve in-flight responses and discard
// speculative connections that never began an HTTP request.
export function createProductionHttpDrain(app, {timeoutMs = 30000} = {}) {
  const sockets = new Map();
  let closing;
  let draining = false;
  const server = createServer((req, res) => {
    if (draining) {
      res.writeHead(503, {'Cache-Control': 'no-store', Connection: 'close'});
      res.end();
      return;
    }
    const state = sockets.get(req.socket);
    state.seenRequest = true;
    state.active++;
    function release() {
      res.off('finish', release);
      res.off('close', release);
      state.active--;
      if (draining && state.active === 0) req.socket.end();
    }
    res.once('finish', release);
    res.once('close', release);
    app(req, res);
  });

  server.on('connection', socket => {
    sockets.set(socket, {active: 0, seenRequest: false});
    socket.once('close', () => sockets.delete(socket));
    if (draining) socket.destroy();
  });

  function close() {
    if (closing) return closing;
    draining = true;
    closing = new Promise((resolve, reject) => {
      const deadline = setTimeout(() => {
        for (const socket of sockets.keys()) socket.destroy();
        reject(Error('PRODUCTION_HTTP_DRAIN_DEADLINE'));
      }, timeoutMs);
      server.close(error => {
        clearTimeout(deadline);
        if (error) reject(error);
        else resolve();
      });
      for (const [socket, state] of sockets) {
        if (state.active > 0) continue;
        if (state.seenRequest) socket.end();
        else socket.destroy();
      }
    });
    return closing;
  }

  return Object.freeze({server, close});
}
