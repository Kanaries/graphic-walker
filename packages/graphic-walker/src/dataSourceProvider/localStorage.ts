import { createMemoryProvider, type IMemoryDataSourceProvider } from './memory';

const key = 'KANARIES_GRAPHIC_WALKER_DATA';

/** Keeps datasets for the next visit. Large files read into columns do not fit into the storage, so they last until the page is closed. */
export function createLocalStorageProvider(): IMemoryDataSourceProvider {
    const provider = createMemoryProvider(localStorage.getItem(key));
    provider.registerCallback(() => {
        try {
            localStorage.setItem(key, provider.exportData());
        } catch (error) {
            // Most likely the data is over the quota. It stays usable until the page is closed.
            console.warn('The datasets could not be saved to localStorage.', error);
        }
    });
    return provider;
}
