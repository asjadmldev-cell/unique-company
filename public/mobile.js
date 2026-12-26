export const offlineMode = location.hostname === 'appassets.androidplatform.net' || new URLSearchParams(location.search).get('app') === 'local';
export const mobileMode = offlineMode || new URLSearchParams(location.search).get('app') === 'admin' || /UKZAdminAndroid\//.test(navigator.userAgent);
export const nativeMode = /UKZAdminAndroid\//.test(navigator.userAgent);
if (mobileMode) document.documentElement.classList.add('admin-app');
if(nativeMode){
  document.documentElement.classList.add('native-app');
  document.querySelector('meta[name="viewport"]')?.setAttribute('content','width=device-width, initial-scale=1.0, minimum-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover');
  document.addEventListener('ukz:ui-ready',()=>prompt('UKZ_UI_READY',''));
}
if (offlineMode) document.documentElement.classList.add('offline-app');
export function saveNativeFile(filename, mime, data) {
  if (!nativeMode) return false;
  const result = prompt('UKZ_SAVE_FILE', JSON.stringify({filename,mime,data}));
  if (result !== 'accepted') throw new Error('File saving was cancelled or unavailable.');
  return true;
}
export async function saveFile(filename, mime, content) {
  const blob = content instanceof Blob ? content : new Blob([content], {type:mime});
  if (nativeMode) {
    const data = await new Promise((resolve,reject) => {const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=reject;reader.readAsDataURL(blob);});
    saveNativeFile(filename,mime,data);
  } else {
    const link=document.createElement('a'), url=URL.createObjectURL(blob);link.href=url;link.download=filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
}
