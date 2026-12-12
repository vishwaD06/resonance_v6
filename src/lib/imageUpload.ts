const MAX_RAW_FILE_BYTES = 10 * 1024 * 1024;
const TARGET_DIMENSION_PX = 400;
const MAX_DATA_URL_LENGTH = 140000;

export function isValidProfilePhotoDataUrl(value?: string | null): value is string {
  if (!value || typeof value !== 'string') return false;
  if (value.length > 160000) return false;
  return /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value);
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read the selected image file.'));
      }
    };
    reader.onerror = () => reject(new Error('Failed to read the selected image file.'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Unsupported or corrupted image file.'));
    img.src = src;
  });
}

/**
 * Center-crops and compresses a user-selected photo in-browser into a compact JPEG data URL
 * strictly under Firestore's bounded photoUrl rule limit (~100 KB binary / <= 150k chars).
 */
export async function compressProfilePhoto(file: File): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose a JPG, PNG, or WebP image file.');
  }
  if (file.size > MAX_RAW_FILE_BYTES) {
    throw new Error('Image must be smaller than 10 MB.');
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  const img = await loadImage(rawDataUrl);

  const srcWidth = img.naturalWidth || img.width;
  const srcHeight = img.naturalHeight || img.height;
  if (!srcWidth || !srcHeight) {
    throw new Error('Image dimensions could not be determined.');
  }

  const cropSize = Math.min(srcWidth, srcHeight);
  const sx = Math.floor((srcWidth - cropSize) / 2);
  const sy = Math.floor((srcHeight - cropSize) / 2);

  const sizes = [TARGET_DIMENSION_PX, 320, 256];
  const qualities = [0.82, 0.7, 0.58, 0.45];

  for (const dim of sizes) {
    const canvas = document.createElement('canvas');
    canvas.width = dim;
    canvas.height = dim;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas image processing is unavailable in this browser.');
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dim, dim);
    ctx.drawImage(img, sx, sy, cropSize, cropSize, 0, 0, dim, dim);

    for (const quality of qualities) {
      const encoded = canvas.toDataURL('image/jpeg', quality);
      if (encoded.length <= MAX_DATA_URL_LENGTH && isValidProfilePhotoDataUrl(encoded)) {
        return encoded;
      }
    }
  }

  throw new Error('Photo could not be compressed small enough. Please choose another image.');
}
