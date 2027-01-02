import type { Page } from '@playwright/test';

import { expect, test } from './fixtures';
import { previewOrigin } from './upstream/endpoints';
import { destinationPlace, otherPlace } from './world';

test.use({ viewport: { width: 375, height: 812 }, permissions: [] });

const explanation = (page: Page) =>
  page.getByRole('region', { name: '現在地を出発地に使いますか？' });

async function answerPermissionWith(page: Page, state: PermissionState): Promise<void> {
  await page.addInitScript((answer) => {
    navigator.permissions.query = async () => ({ state: answer }) as PermissionStatus;
  }, state);
}

async function countPositionRequests(page: Page): Promise<() => Promise<number>> {
  await page.addInitScript(() => {
    const counted = window as unknown as { positionRequests: number };
    counted.positionRequests = 0;
    const original = navigator.geolocation.getCurrentPosition.bind(navigator.geolocation);
    navigator.geolocation.getCurrentPosition = (...args) => {
      counted.positionRequests++;
      original(...args);
    };
  });
  return () =>
    page.evaluate(() => (window as unknown as { positionRequests: number }).positionRequests);
}

async function pickPlace(page: Page, field: string, name: string): Promise<void> {
  await page.getByRole('searchbox', { name: field }).fill('テスト');
  await page.getByRole('button', { name: new RegExp(`^${name} `) }).click();
  await expect(page).toHaveURL('/home');
}

test('説明を読んで「現在地を使う」を押すまで、ブラウザに位置情報を求めない', async ({
  page,
  context,
}) => {
  await answerPermissionWith(page, 'prompt');
  const positionRequests = await countPositionRequests(page);
  await page.goto('/');

  await expect(explanation(page)).toBeVisible();
  expect(await positionRequests()).toBe(0);

  await context.grantPermissions(['geolocation'], { origin: previewOrigin });
  await explanation(page).getByRole('button', { name: '現在地を使う' }).click();

  await expect(page.getByRole('button', { name: '出発 現在地' })).toBeVisible();
  await expect(explanation(page)).toHaveCount(0);
  expect(await positionRequests()).toBe(1);
});

test('現在地を使わなくても、出発地を選んで経路を出せる', async ({ page, upstream }) => {
  await answerPermissionWith(page, 'prompt');
  const positionRequests = await countPositionRequests(page);
  await page.goto('/');

  await explanation(page).getByRole('button', { name: '出発地を自分で選ぶ' }).click();
  await expect(page).toHaveURL('/home/search-origin');
  await pickPlace(page, '出発地を検索', otherPlace.name);
  await page.getByRole('button', { name: '目的地 どこへ歩く?' }).click();
  await pickPlace(page, '目的地を検索', destinationPlace.name);
  await page.getByRole('button', { name: '歩けるルートを探す' }).click();

  await expect(page).toHaveURL('/home/result');
  expect(upstream.guidance[0]?.searchParams.get('from')).toBe(
    `geo:${otherPlace.lat},${otherPlace.lng}`,
  );
  expect(await positionRequests()).toBe(0);
});

test('拒否していることを示し、出発地を選べば先へ進める', async ({ page, upstream: _upstream }) => {
  await answerPermissionWith(page, 'denied');
  await page.goto('/');

  await expect(page.getByRole('status')).toContainText('位置情報が許可されていません');

  await page.getByRole('button', { name: '目的地 どこへ歩く?' }).click();
  await pickPlace(page, '目的地を検索', destinationPlace.name);
  await page.getByRole('button', { name: '出発地を選ぶ' }).click();
  await pickPlace(page, '出発地を検索', otherPlace.name);

  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '歩けるルートを探す' })).toBeVisible();
});
