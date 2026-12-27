import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { fail } from '../errors.js';
import { cleanText, decodeBase64Image, detectImageType, isAllowedExtension } from '../validators.js';

// Limits for every uploaded picture. The decoder stops at MAX_PIXELS, so a tiny file cannot unpack
// into something huge, and it works on one picture at a time.
export const MAX_PIXELS = 25_000_000;
export const PREVIEW_EDGE = 2048;
sharp.cache(false);
sharp.concurrency(1);

/** Checks the size, the real file type and the extension of a base64 upload. */
export function readUpload(body, { maxBytes, tooLarge, wrongType, missing }) {
  const filename = cleanText(body.filename, 140).replace(/[\u0000-\u001f\u007f/\\]/g, '_');
  const buffer = decodeBase64Image(body.data_base64);
  if (!filename || buffer.length === 0) fail(missing);
  if (buffer.length > maxBytes) fail(tooLarge, 413);
  const type = detectImageType(buffer);
  if (!type || !isAllowedExtension(filename, type)) fail(wrongType);
  return { filename, buffer, type };
}

/**
 * Really decodes the picture, turns it upright and writes a fresh copy without any metadata, so no
 * GPS position or camera details are ever served. Returns { buffer, width, height, type }.
 */
export async function cleanCopy(input, { filename, edge = PREVIEW_EDGE } = {}) {
  const broken = () => fail(`"${filename}" could not be read as an image. Try saving it again as JPEG or PNG.`, 400, 'BAD_IMAGE');
  let info;
  try {
    info = await sharp(input, { limitInputPixels: false }).metadata();
  } catch {
    return broken();
  }
  if (!info.width || !info.height || !['jpeg', 'png', 'webp'].includes(info.format)) broken();
  if (info.width * info.height > MAX_PIXELS) {
    fail(`"${filename}" is larger than 25 megapixels. Use a smaller version of it.`, 413, 'TOO_MANY_PIXELS');
  }
  try {
    const picture = sharp(input, { limitInputPixels: MAX_PIXELS, failOn: 'error' }).timeout({ seconds: 20 }).rotate()
      .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true });
    const { data, info: out } = await (info.hasAlpha ? picture.webp({ quality: 86 }) : picture.jpeg({ quality: 86 })).toBuffer({ resolveWithObject: true });
    return { buffer: data, width: out.width, height: out.height, type: info.hasAlpha ? 'webp' : 'jpg' };
  } catch {
    return broken();
  }
}

/**
 * Writes files under temporary names first. `keep` gives them their final names, `discard` removes
 * whatever is left, so a failed save never leaves a half-written picture behind.
 */
export function stageFiles(dir, files) {
  fs.mkdirSync(dir, { recursive: true });
  const staged = [];
  const discard = () => staged.splice(0).forEach(({ temp }) => fs.rmSync(temp, { force: true }));
  try {
    for (const { name, buffer } of files) {
      const temp = path.join(dir, `.tmp-${crypto.randomUUID()}`);
      staged.push({ temp, name });
      fs.writeFileSync(temp, buffer, { mode: 0o600 });
    }
  } catch (err) {
    discard();
    throw err;
  }
  return {
    keep() {
      for (const { temp, name } of staged.splice(0)) fs.renameSync(temp, path.join(dir, name));
    },
    discard
  };
}

export const randomName = (type) => `${crypto.randomUUID()}.${type}`;
