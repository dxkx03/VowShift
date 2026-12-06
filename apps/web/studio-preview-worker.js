import { renderStudioFrame } from "/studio-render.mjs";

self.onmessage = async ({data}) => {
  try {
    const png = await renderStudioFrame(data);
    self.postMessage(png, [png.buffer]);
  } catch {
    self.postMessage(null);
  }
};
