import * as entry from './index';
import * as client from './computation/engine/client';

// The components need a browser, and the workers need the bundler.
jest.mock('./root', () => ({}));
jest.mock('./vanilla', () => ({}));
jest.mock('./renderer/pureRenderer', () => ({}));
jest.mock('./dataSource', () => ({}));
jest.mock('./components/filterContext', () => ({}));
jest.mock('./components/pivotTable', () => ({}));
jest.mock('./utils/colors', () => ({}));
jest.mock('./services', () => ({}));

test('the package exports the errors that datasets reject with', () => {
    expect(entry.DatasetClosedError).toBe(client.DatasetClosedError);
    expect(entry.EngineUnavailableError).toBe(client.EngineUnavailableError);
});
