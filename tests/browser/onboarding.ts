import { expect, type BrowserContext } from '@playwright/test';

/**
 * Clear the first-run privacy screen for a fresh browser profile.
 *
 * Nothing on a page is read until the user has seen that screen:
 * `canReadUrl` answers false while `onboardingComplete` is false, so a spec
 * that skips this gets no tab context, no explanation and no highlights.
 * Clicking Continue is the path a user takes, and it leaves the default
 * blocked domains in place for the tests that check them.
 */
export async function completePrivacyOnboarding(
  context: BrowserContext, extensionId: string,
): Promise<void> {
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/sidepanel.html`);
  await expect(panel.getByRole('heading', { name: 'Your privacy controls' })).toBeVisible();
  await panel.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(panel.getByRole('navigation')).toBeVisible();
  await panel.close();
}
