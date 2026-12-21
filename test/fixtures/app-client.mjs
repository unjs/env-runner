// Reports what the app sees of the client and of env-runner's runner headers.
export default {
  fetch(request) {
    return Response.json({
      ip: request.ip ?? null,
      secret: request.headers.get("x-env-runner-secret"),
      clientIp: request.headers.get("x-env-runner-client-ip"),
    });
  },
  websocket: {
    open(peer) {
      peer.send(
        JSON.stringify({
          ip: peer.request?.ip ?? null,
          remoteAddress: peer.remoteAddress ?? null,
          secret: peer.request?.headers.get("x-env-runner-secret") ?? null,
        }),
      );
    },
  },
};
