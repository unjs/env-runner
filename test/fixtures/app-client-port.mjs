// Responds with the client's port: the same port means the same connection.
export default {
  fetch(request) {
    const runtime = request.runtime;
    const port =
      runtime?.node?.req.socket.remotePort ??
      runtime?.bun?.server.requestIP(request)?.port ??
      runtime?.deno?.info.remoteAddr.port;
    return new Response(String(port));
  },
};
