export default {
  fetch() {
    return new Response("ok");
  },
  ipc: {
    onOpen() {
      throw new Error("ipc open failed");
    },
  },
};
