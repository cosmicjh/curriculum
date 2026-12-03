import assert from 'node:assert/strict';

export const chromiumChannel=process.env.PLAYWRIGHT_CHANNEL||(process.platform==='win32'?'msedge':undefined);

export function disableFullscreen(target){
  return target.addInitScript(()=>Object.defineProperty(document,'fullscreenEnabled',{value:false}));
}

export async function assertWindowed(page){
  assert.equal(await page.evaluate(()=>Boolean(document.fullscreenElement)),false,
    'This browser step requires windowed mode. Exit fullscreen before resizing the viewport or using host navigation.');
}

export async function resizeViewport(page,viewport){
  await assertWindowed(page);
  await page.setViewportSize(viewport);
}
