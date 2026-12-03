const { getHeapStatistics } = require("node:v8");

module.exports = {
  fetch() {
    return Response.json({
      format: "commonjs",
      execArgv: process.execArgv,
      heapSizeLimit: getHeapStatistics().heap_size_limit,
    });
  },
};
