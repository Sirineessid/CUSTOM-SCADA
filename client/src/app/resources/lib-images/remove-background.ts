/**
 * custom-SCADA: background of an image (PNG, JPG) made transparent, like a magic wand clicked on its border:
 * the color of the border (most frequent) and the pixels of a close color touching the border are removed,
 * the white or colored parts inside the object are kept; then the image is cut to the object.
 * shortcut: works for a plain background (white, one color); a photo or gradient background needs an AI tool
 */

const TOLERANCE = 48;
const MAX_SIZE = 1600;

export async function removeBackground(file: Blob): Promise<string> {
    const image = await loadImage(file);
    const scale = Math.min(1, MAX_SIZE / Math.max(image.width, image.height));
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height);
    clearBackground(data.data, width, height);
    ctx.putImageData(data, 0, 0);
    return cropToContent(canvas, data.data);
}

/** pixels of the background set transparent (exported for the self-check) */
export function clearBackground(px: Uint8ClampedArray, width: number, height: number) {
    const border: number[] = [];
    for (let x = 0; x < width; x++) {
        border.push(x, (height - 1) * width + x);
    }
    for (let y = 0; y < height; y++) {
        border.push(y * width, y * width + width - 1);
    }
    // already transparent around the object: nothing to remove
    if (border.filter(i => px[i * 4 + 3] < 128).length > border.length / 2) {
        return;
    }
    const counts = new Map<number, number>();
    border.forEach(i => {
        const key = (px[i * 4] >> 4) << 8 | (px[i * 4 + 1] >> 4) << 4 | px[i * 4 + 2] >> 4;
        counts.set(key, (counts.get(key) || 0) + 1);
    });
    const key = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const ref = border.find(i => ((px[i * 4] >> 4) << 8 | (px[i * 4 + 1] >> 4) << 4 | px[i * 4 + 2] >> 4) === key);
    const [r, g, b] = [px[ref * 4], px[ref * 4 + 1], px[ref * 4 + 2]];
    const distance = (i: number) => Math.max(Math.abs(px[i * 4] - r), Math.abs(px[i * 4 + 1] - g), Math.abs(px[i * 4 + 2] - b));

    const removed = new Uint8Array(width * height);
    const stack = border.filter(i => distance(i) <= TOLERANCE);
    stack.forEach(i => removed[i] = 1);
    while (stack.length) {
        const i = stack.pop();
        const x = i % width;
        const next = [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width];
        for (const n of next) {
            if (n >= 0 && n < removed.length && !removed[n] && distance(n) <= TOLERANCE) {
                removed[n] = 1;
                stack.push(n);
            }
        }
    }
    for (let i = 0; i < removed.length; i++) {
        if (removed[i]) {
            px[i * 4 + 3] = 0;
        } else if (touches(removed, i, width)) {
            // edge of the object: half transparent when close to the background (no white halo)
            const d = distance(i);
            if (d < TOLERANCE * 2) {
                px[i * 4 + 3] = Math.round(px[i * 4 + 3] * (d - TOLERANCE) / TOLERANCE);
            }
        }
    }
}

function touches(removed: Uint8Array, i: number, width: number) {
    const x = i % width;
    return (x > 0 && removed[i - 1]) || (x < width - 1 && removed[i + 1]) || removed[i - width] || removed[i + width];
}

function cropToContent(canvas: HTMLCanvasElement, px: Uint8ClampedArray): string {
    const { width, height } = canvas;
    let x0 = width, y0 = height, x1 = -1, y1 = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (px[(y * width + x) * 4 + 3] > 10) {
                x0 = Math.min(x0, x); x1 = Math.max(x1, x);
                y0 = Math.min(y0, y); y1 = Math.max(y1, y);
            }
        }
    }
    if (x1 < 0) {
        return canvas.toDataURL('image/png');
    }
    const out = document.createElement('canvas');
    out.width = x1 - x0 + 1;
    out.height = y1 - y0 + 1;
    out.getContext('2d').drawImage(canvas, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
}

function loadImage(file: Blob): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const image = new Image();
        image.onload = () => {
            URL.revokeObjectURL(url);
            resolve(image);
        };
        image.onerror = err => {
            URL.revokeObjectURL(url);
            reject(err);
        };
        image.src = url;
    });
}
