import { getHeapStatistics } from "node:v8";

export default {
  fetch() {
    return Response.json({
      format: "module",
      execArgv: process.execArgv,
      heapSizeLimit: getHeapStatistics().heap_size_limit,
    });
  },
};
