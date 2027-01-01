import type { Page } from '@playwright/test';
import type {} from './native-renderer.fixture';

/**
 * Keep the in-flight list reachable while the editor unmounts and replaces
 * renderers. Chromium can otherwise collect the promise during evaluation.
 * An object handle retains the original request without starting it twice.
 */
export async function exportChartList(page: Page) {
    const pending = await page.evaluateHandle(() => ({ result: window.gw.host.exportChartList() }));
    try {
        return await pending.evaluate(request => request.result);
    } finally {
        await pending.dispose();
    }
}
