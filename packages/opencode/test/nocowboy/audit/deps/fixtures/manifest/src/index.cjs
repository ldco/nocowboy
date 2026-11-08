const { chunk } = require("lodash")

module.exports = { value: chunk([1, 2, 3], 2) }
