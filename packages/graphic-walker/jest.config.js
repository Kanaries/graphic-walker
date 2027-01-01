/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
    preset: 'ts-jest',
    testEnvironment: 'node',
    moduleNameMapper: {
        '^@/(.*)$': '<rootDir>/src/$1',
        '^nanoid$': '<rootDir>/tests/shims/nanoid.cjs',
        '^d3-format$': '<rootDir>/../../node_modules/d3-format/dist/d3-format.js',
        // Vega and Vega-Lite export ES modules only. These are their script builds.
        '^vega$': '<rootDir>/../../node_modules/vega/build/vega.js',
        '^vega-lite$': '<rootDir>/../../node_modules/vega-lite/build/vega-lite.min.js',
    },
    testPathIgnorePatterns: ['<rootDir>/dist/', '<rootDir>/tests/e2e/'],
};
