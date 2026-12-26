import {q} from './db.js';

export const storedImageName = /^saved-[0-9a-f-]{36}\.(png|jpg|webp)$/;
export async function storedProductImage(filename) {
  if (!storedImageName.test(filename)) return null;
  return (await q('SELECT mime_type,data FROM product_images WHERE filename=$1',[filename])).rows[0] || null;
}

export async function serveProductImage(req,res,next) {
  if (!storedImageName.test(req.params.filename)) return next();
  try {
    const image=await storedProductImage(req.params.filename);
    if (!image) return res.status(404).end();
    res.set({'Content-Type':image.mime_type,'Cache-Control':'public, max-age=31536000, immutable','X-Content-Type-Options':'nosniff'}).send(image.data);
  } catch(error) { next(error); }
}
