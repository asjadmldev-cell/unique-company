// Memory only: never persist customer data or credentials on the device.
export function createReadCache(fetchRead, {maxAge=60000, limit=60}={}) {
  const values=new Map(), pending=new Map();let generation=0;
  const clear=()=>{generation++;values.clear();pending.clear();};
  function fresh(path) {
    if(pending.has(path))return pending.get(path);
    const started=generation;
    const job=fetchRead(path).then(data=>{
      if(started===generation){values.delete(path);values.set(path,{data:structuredClone(data),at:Date.now()});while(values.size>limit)values.delete(values.keys().next().value);}
      return data;
    }).finally(()=>{if(pending.get(path)===job)pending.delete(path);});
    pending.set(path,job);return job;
  }
  async function read(path,{revalidate=true,onUpdate,onError}={}) {
    const entry=values.get(path),started=generation;
    if(!revalidate&&pending.has(path))return structuredClone(await pending.get(path));
    if(!entry||Date.now()-entry.at>maxAge)return structuredClone(await fresh(path));
    if(revalidate)fresh(path).then(data=>{
      if(started===generation&&JSON.stringify(data)!==JSON.stringify(entry.data))onUpdate?.();
    }).catch(error=>{if(started===generation){values.delete(path);onError?.(error);}});
    return structuredClone(entry.data);
  }
  return {read,clear,prefetch:path=>fresh(path)};
}
