/** @type {import('jest').Config} */
module.exports = {
  transform: {
    '\\.tsx?$': '<rootDir>/jest.transform.cjs',
  },
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
};
