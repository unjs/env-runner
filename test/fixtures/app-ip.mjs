export default {
  fetch(request) {
    return Response.json({
      ip: request.ip ?? null,
      header: request.headers.get("x-env-runner-client-ip"),
      nodeHeader: request.runtime?.node?.req?.headers["x-env-runner-client-ip"] ?? null,
    });
  },
};
