/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
    preset: 'ts-jest',
    testEnvironment: 'node',
    moduleNameMapper: {
        '^@/(.*)$': '<rootDir>/src/$1',
        '^nanoid$': '<rootDir>/tests/shims/nanoid.cjs',
        '^(d3-(?:format|time-format|time|array))$': '<rootDir>/../../node_modules/$1/dist/$1.js',
    },
    testPathIgnorePatterns: ['<rootDir>/dist/', '<rootDir>/tests/e2e/'],
};
