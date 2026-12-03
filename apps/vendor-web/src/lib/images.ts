/** Photos are shrunk on the phone before upload: quicker on site data, and well under the API's 4 MB cap. */
export const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
export const PHOTO_MAX_SIDE = 1600;

export function fitWithin(width: number, height: number, maxSide: number): { width: number; height: number } {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

const toJpeg = (canvas: HTMLCanvasElement, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));

/** A JPEG of at most PHOTO_MAX_SIDE pixels. If the browser cannot decode the file (some HEIC), send it as it is. */
export async function preparePhoto(file: File): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height } = fitWithin(bitmap.width, bitmap.height, PHOTO_MAX_SIDE);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0, width, height);
    const jpeg = await toJpeg(canvas, 0.82);
    if (jpeg && jpeg.size <= MAX_UPLOAD_BYTES) return jpeg;
  } catch {
    // fall through to the original file
  }
  if (file.size > MAX_UPLOAD_BYTES) throw new Error("That photo is larger than 4 MB and could not be shrunk. Take a smaller one.");
  return file;
}
