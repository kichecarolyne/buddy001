/* Shared client-side media validation. Storage bucket policies remain the security boundary. */
window.BuddyUploads = (() => {
  const MAX_BYTES = 50 * 1024 * 1024;
  const IMAGE_TYPES = ['image/jpeg','image/png','image/webp','image/gif'];
  const VIDEO_TYPES = ['video/mp4','video/webm','video/ogg'];
  function validate(file, {kind='any', maxBytes=MAX_BYTES}={}) {
    if (!file) throw new Error('Choose a file to upload.');
    if (file.size > maxBytes) throw new Error(`Choose a file smaller than ${Math.floor(maxBytes/1024/1024)} MB.`);
    const allowed = kind === 'image' ? IMAGE_TYPES : kind === 'video' ? VIDEO_TYPES : [...IMAGE_TYPES,...VIDEO_TYPES];
    if (!allowed.includes(file.type)) throw new Error(kind === 'image' ? 'Choose a JPG, PNG, WebP or GIF image.' : kind === 'video' ? 'Choose an MP4, WebM or OGG video.' : 'This file type is not supported.');
    return {type: VIDEO_TYPES.includes(file.type) ? 'video' : 'image', size:file.size, mimeType:file.type};
  }
  return {validate, MAX_BYTES, IMAGE_TYPES, VIDEO_TYPES};
})();
