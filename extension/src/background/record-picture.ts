type Shot = { mimeType: string; base64: string };

/** What the Bridge keeps of one picture. A PNG of a whole window is usually larger, and used to be left out. */
const MOST = 190_000;
const SIZES: Array<[width: number, quality: number]> = [[1280, 0.75], [960, 0.65], [720, 0.5]];

/** The picture a run leaves in its record, scaled down until it can be kept. */
export async function forRecord(shot: Shot): Promise<Shot> {
  let image: ImageBitmap | undefined;
  try {
    image = await createImageBitmap(await (await fetch(`data:${shot.mimeType};base64,${shot.base64}`)).blob());
    for (const [width, quality] of SIZES) {
      const scale = Math.min(1, width / image.width), canvas = new OffscreenCanvas(Math.round(image.width * scale), Math.round(image.height * scale));
      canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await canvas.convertToBlob({ type: "image/webp", quality });
      if (blob.size > MOST) continue;
      let binary = "";
      const bytes = new Uint8Array(await blob.arrayBuffer());
      for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return { mimeType: blob.type, base64: btoa(binary) };
    }
  } catch { /* The picture as it was taken may still be small enough. */ }
  finally { image?.close(); }
  return shot;
}
